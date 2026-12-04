// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {WOTSPlus} from "./lib/WOTSPlus.sol";

/// @title QuantumVault
/// @notice Vault personnel : les fonds (natif et ERC-20) ne sortent qu'avec une signature WOTS+
///         vérifiée on-chain. Il n'existe aucun chemin ECDSA : le wallet qui paie le gas ne peut
///         rien déplacer, et personne d'autre non plus.
/// @dev Clone EIP-1167 créé par la factory, un par wallet.
///      - Aucune administration : pas d'owner, pas de pause, pas d'upgrade.
///      - `msg.sender` n'a aucun rôle : n'importe qui peut relayer une action signée, personne ne
///        peut en changer un paramètre (tout est dans le message signé).
///      - Clés à usage unique : chaque message signé désigne la clé suivante, et le contrat
///        remplace la clé avant tout transfert.
///      - La clé de secours, post-quantique elle aussi, peut remplacer la clé principale.
contract QuantumVault is ReentrancyGuard {
    using SafeERC20 for IERC20;

    bytes32 public constant WITHDRAW_TYPEHASH = keccak256(
        "VaultWithdraw(uint256 chainId,address vault,uint256 nonce,address token,address to,uint256 amount,uint256 deadline,bytes32 nextPubKeyHash)"
    );
    bytes32 public constant RECOVER_TYPEHASH = keccak256(
        "VaultRecover(uint256 chainId,address vault,uint256 nonce,bytes32 newPubKeyHash,bytes32 nextRecoveryKeyHash,uint256 deadline)"
    );

    /// @notice Adresse qui a créé le vault. Purement informatif : ne donne aucun droit.
    address public creator;
    bytes32 public pubKeyHash;
    bytes32 public recoveryKeyHash;
    uint256 public nonce;
    /// @notice Nombre de récupérations déjà faites (indice de la clé de secours courante).
    uint256 public recoveries;
    bool private _initialized;

    event Initialized(address indexed creator, bytes32 pubKeyHash, bytes32 recoveryKeyHash);
    event NativeReceived(address indexed from, uint256 amount);
    event Withdrawn(
        address indexed token, address indexed to, uint256 amount, uint256 nonce, bytes32 indexed nextPubKeyHash
    );
    event Recovered(bytes32 indexed newPubKeyHash, bytes32 indexed nextRecoveryKeyHash, uint256 nonce);

    error AlreadyInitialized();
    error Expired();
    error InvalidKey();
    error InvalidRecipient();
    error InvalidSignature();
    error NativeTransferFailed();

    constructor() {
        _initialized = true; // l'implémentation elle-même est inutilisable
    }

    /// @notice Appelé une seule fois par la factory, dans la transaction de création.
    function initialize(address creator_, bytes32 pubKeyHash_, bytes32 recoveryKeyHash_) external {
        if (_initialized) revert AlreadyInitialized();
        _initialized = true;
        if (pubKeyHash_ == bytes32(0) || recoveryKeyHash_ == bytes32(0) || pubKeyHash_ == recoveryKeyHash_) {
            revert InvalidKey();
        }
        creator = creator_;
        pubKeyHash = pubKeyHash_;
        recoveryKeyHash = recoveryKeyHash_;
        emit Initialized(creator_, pubKeyHash_, recoveryKeyHash_);
    }

    /// @notice Dépôt natif. Les ERC-20 se déposent par un simple transfert vers le vault.
    receive() external payable {
        emit NativeReceived(msg.sender, msg.value);
    }

    /// @notice Retire `amount` de `token` (address(0) = natif) vers `to`.
    /// @param nextPubKeyHash engagement de la clé qui signera l'action suivante.
    function withdraw(
        address token,
        address to,
        uint256 amount,
        uint256 deadline,
        bytes32 nextPubKeyHash,
        bytes calldata signature
    ) external nonReentrant {
        if (block.timestamp > deadline) revert Expired();
        if (to == address(0) || to == address(this)) revert InvalidRecipient();
        bytes32 current = pubKeyHash;
        if (nextPubKeyHash == bytes32(0) || nextPubKeyHash == current || nextPubKeyHash == recoveryKeyHash) {
            revert InvalidKey();
        }
        uint256 n = nonce;
        _check(current, withdrawDigest(n, token, to, amount, deadline, nextPubKeyHash), signature);

        // la clé est consommée avant tout appel externe
        nonce = n + 1;
        pubKeyHash = nextPubKeyHash;
        emit Withdrawn(token, to, amount, n, nextPubKeyHash);

        if (token == address(0)) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert NativeTransferFailed();
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }

    /// @notice Récupération : la clé de secours installe une nouvelle clé principale et désigne
    ///         la clé de secours suivante (elle aussi est à usage unique).
    function recover(bytes32 newPubKeyHash, bytes32 nextRecoveryKeyHash, uint256 deadline, bytes calldata signature)
        external
        nonReentrant
    {
        if (block.timestamp > deadline) revert Expired();
        bytes32 currentRecovery = recoveryKeyHash;
        if (
            newPubKeyHash == bytes32(0) || nextRecoveryKeyHash == bytes32(0) || newPubKeyHash == nextRecoveryKeyHash
                || newPubKeyHash == currentRecovery || nextRecoveryKeyHash == currentRecovery
                || newPubKeyHash == pubKeyHash || nextRecoveryKeyHash == pubKeyHash
        ) revert InvalidKey();
        uint256 n = nonce;
        _check(currentRecovery, recoverDigest(n, newPubKeyHash, nextRecoveryKeyHash, deadline), signature);

        nonce = n + 1;
        recoveries += 1;
        pubKeyHash = newPubKeyHash;
        recoveryKeyHash = nextRecoveryKeyHash;
        emit Recovered(newPubKeyHash, nextRecoveryKeyHash, n);
    }

    function withdrawDigest(
        uint256 nonce_,
        address token,
        address to,
        uint256 amount,
        uint256 deadline,
        bytes32 nextPubKeyHash
    ) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                WITHDRAW_TYPEHASH, block.chainid, address(this), nonce_, token, to, amount, deadline, nextPubKeyHash
            )
        );
    }

    function recoverDigest(uint256 nonce_, bytes32 newPubKeyHash, bytes32 nextRecoveryKeyHash, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode(
                RECOVER_TYPEHASH, block.chainid, address(this), nonce_, newPubKeyHash, nextRecoveryKeyHash, deadline
            )
        );
    }

    function _check(bytes32 keyHash, bytes32 digest, bytes calldata signature) private pure {
        if (signature.length != WOTSPlus.SIGNATURE_LENGTH || WOTSPlus.pubKeyHashFromSig(digest, signature) != keyHash)
        {
            revert InvalidSignature();
        }
    }
}
