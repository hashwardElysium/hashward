// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {WOTSPlus} from "./lib/WOTSPlus.sol";

/// @title QuantumPool
/// @notice Pool de dépôts en monnaie native dont chaque position ne peut être retirée qu'avec une
///         signature WOTS+ vérifiée on-chain. Les déposants se partagent, au prorata, la part des
///         revenus de la plateforme que le contrat de revenus verse ici.
/// @dev Sans owner, sans pause, sans upgrade. Une position est identifiée par l'engagement de sa
///      première clé ; chaque retrait consomme la clé courante et installe la suivante. Les gains
///      sortent avec le retrait (montant 0 = réclamer seulement), donc eux aussi sous signature.
contract QuantumPool {
    uint256 private constant PRECISION = 1e27;

    bytes32 public constant WITHDRAW_TYPEHASH = keccak256(
        "PoolWithdraw(uint256 chainId,address pool,bytes32 position,uint256 nonce,address to,uint256 amount,uint256 deadline,bytes32 nextPubKeyHash)"
    );

    struct Position {
        bytes32 pubKeyHash;
        uint256 amount;
        uint256 debt;
        uint256 pending;
        uint256 nonce;
    }

    mapping(bytes32 => Position) public positions;
    uint256 public totalDeposits;
    uint256 public accRewardPerShare;
    /// @notice Revenus reçus alors que le pool était vide : distribués au prochain apport.
    uint256 public unallocated;
    uint256 public totalRewards;
    uint256 public depositors;

    uint256 private locked = 1;

    event Deposited(bytes32 indexed position, address indexed from, uint256 amount);
    event Withdrawn(
        bytes32 indexed position, address indexed to, uint256 amount, uint256 rewards, bytes32 nextPubKeyHash
    );
    event RewardsAdded(address indexed from, uint256 amount);

    error ZeroAmount();
    error Expired();
    error InvalidKey();
    error InvalidRecipient();
    error InvalidSignature();
    error Insufficient();
    error TransferFailed();

    modifier nonReentrant() {
        require(locked == 1, "REENTRANCY");
        locked = 2;
        _;
        locked = 1;
    }

    /// @notice Dépose dans la position `id`. Si elle n'existe pas, elle est créée et sa première
    ///         clé est `id` lui-même (l'engagement WOTS+ de la clé du déposant).
    function deposit(bytes32 id) external payable nonReentrant {
        if (msg.value == 0) revert ZeroAmount();
        if (id == bytes32(0)) revert InvalidKey();
        Position storage p = positions[id];
        if (p.pubKeyHash == bytes32(0)) {
            p.pubKeyHash = id;
            unchecked {
                ++depositors;
            }
        }
        _settle(p);
        p.amount += msg.value;
        p.debt = (p.amount * accRewardPerShare) / PRECISION;
        totalDeposits += msg.value;
        emit Deposited(id, msg.sender, msg.value);
    }

    /// @notice Retire `amount` (0 = seulement les gains) et tous les gains de la position vers `to`.
    function withdraw(
        bytes32 id,
        address to,
        uint256 amount,
        uint256 deadline,
        bytes32 nextPubKeyHash,
        bytes calldata signature
    ) external nonReentrant {
        if (block.timestamp > deadline) revert Expired();
        if (to == address(0) || to == address(this)) revert InvalidRecipient();
        Position storage p = positions[id];
        bytes32 current = p.pubKeyHash;
        if (current == bytes32(0) || nextPubKeyHash == bytes32(0) || nextPubKeyHash == current) revert InvalidKey();
        if (amount > p.amount) revert Insufficient();
        bytes32 digest = withdrawDigest(id, p.nonce, to, amount, deadline, nextPubKeyHash);
        if (
            signature.length != WOTSPlus.SIGNATURE_LENGTH
                || WOTSPlus.pubKeyHashFromSig(digest, signature) != current
        ) revert InvalidSignature();

        _settle(p);
        uint256 rewards = p.pending;
        p.pending = 0;
        p.nonce += 1;
        p.pubKeyHash = nextPubKeyHash;
        p.amount -= amount;
        p.debt = (p.amount * accRewardPerShare) / PRECISION;
        totalDeposits -= amount;
        emit Withdrawn(id, to, amount, rewards, nextPubKeyHash);

        (bool ok,) = to.call{value: amount + rewards}("");
        if (!ok) revert TransferFailed();
    }

    /// @notice Apport de revenus, réparti entre les déposants présents.
    function notifyReward() external payable {
        if (msg.value == 0) revert ZeroAmount();
        totalRewards += msg.value;
        if (totalDeposits == 0) {
            unallocated += msg.value;
        } else {
            accRewardPerShare += ((msg.value + unallocated) * PRECISION) / totalDeposits;
            unallocated = 0;
        }
        emit RewardsAdded(msg.sender, msg.value);
    }

    function claimable(bytes32 id) external view returns (uint256) {
        Position memory p = positions[id];
        return p.pending + (p.amount * accRewardPerShare) / PRECISION - p.debt;
    }

    function withdrawDigest(
        bytes32 id,
        uint256 nonce,
        address to,
        uint256 amount,
        uint256 deadline,
        bytes32 nextPubKeyHash
    ) public view returns (bytes32) {
        return keccak256(
            abi.encode(WITHDRAW_TYPEHASH, block.chainid, address(this), id, nonce, to, amount, deadline, nextPubKeyHash)
        );
    }

    function _settle(Position storage p) private {
        p.pending += (p.amount * accRewardPerShare) / PRECISION - p.debt;
    }
}
