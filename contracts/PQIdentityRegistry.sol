// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {XMSS} from "./lib/XMSS.sol";

/// @title PQIdentityRegistry
/// @notice Identités post-quantiques : un arbre de 256 clés WOTS+ à usage unique par wallet.
/// @dev Ce que pqc.market garde dans une base de données est ici on-chain :
///      - l'ancrage (wallet <-> racine) est une écriture de ce contrat, datée par le bloc ;
///      - le registre des feuilles consommées est un bitmap : la réutilisation d'une clé à usage
///        unique est refusée par le contrat, pas par un serveur ;
///      - chaque signature est vérifiée on-chain (keccak256 uniquement, aucune courbe).
///
///      Le contrat n'a ni owner ni fonction d'administration.
///
///      Un message signé est toujours
///        keccak256(abi.encode(TYPEHASH, chainId, registre, consommateur, compte, racine, feuille, payload))
///      où « consommateur » est le contrat (ou le compte) qui appelle `consume`. Une signature
///      faite pour le launchpad ne peut donc être rejouée ni ailleurs ni par quelqu'un d'autre.
contract PQIdentityRegistry {
    bytes32 public constant MESSAGE_TYPEHASH = keccak256(
        "PQMessage(uint256 chainId,address registry,address consumer,address account,bytes32 root,uint256 leaf,bytes32 payload)"
    );
    bytes32 public constant REGISTER_TYPEHASH = keccak256("PQRegister(bytes32 pubSeed,bytes32 root)");
    bytes32 public constant ROTATE_TYPEHASH = keccak256("PQRotate(bytes32 newPubSeed,bytes32 newRoot)");
    bytes32 public constant PROOF_TYPEHASH = keccak256("PQProof(bytes32 challenge)");
    uint256 public constant LEAVES = 256;

    struct Identity {
        bytes32 pubSeed;
        bytes32 root;
        uint64 registeredAt;
        uint32 generation; // nombre de rotations
    }

    mapping(address => Identity) public identityOf;
    /// @notice Compte propriétaire d'une racine (actuelle ou passée). Une racine ne sert qu'une fois.
    mapping(bytes32 => address) public accountOfRoot;
    /// @notice Feuilles déjà consommées, par racine (bit i = feuille i).
    mapping(bytes32 => uint256) public usedLeaves;
    uint256 public identityCount;

    event Registered(address indexed account, bytes32 indexed root, bytes32 pubSeed);
    event Rotated(address indexed account, bytes32 indexed oldRoot, bytes32 indexed newRoot, bytes32 newPubSeed);
    event LeafConsumed(
        address indexed account, bytes32 indexed root, uint256 leaf, address indexed consumer, bytes32 payload
    );
    event Proved(address indexed account, bytes32 indexed root, uint256 leaf, bytes32 challenge);

    error AlreadyRegistered();
    error NotRegistered();
    error RootTaken();
    error InvalidKey();
    error InvalidLeaf();
    error LeafUsed();
    error InvalidSignature();

    // ------------------------------------------------------------------ enregistrement

    /// @notice Lie `msg.sender` à la racine d'un arbre. La transaction prouve le côté wallet ;
    ///         la feuille 0, qui signe l'énoncé d'enregistrement, prouve le côté post-quantique.
    function register(bytes32 pubSeed, bytes32 root, bytes calldata sig0) external {
        if (identityOf[msg.sender].root != bytes32(0)) revert AlreadyRegistered();
        _install(msg.sender, pubSeed, root, 0, sig0);
        unchecked {
            ++identityCount;
        }
        emit Registered(msg.sender, root, pubSeed);
    }

    /// @notice Remplace l'arbre (256 signatures épuisées, ou clés à renouveler). Une feuille encore
    ///         libre de l'ancien arbre signe le nouveau ; la feuille 0 du nouveau signe son ancrage.
    function rotate(bytes32 newPubSeed, bytes32 newRoot, uint256 oldLeaf, bytes calldata oldSig, bytes calldata sig0)
        external
    {
        Identity memory id = identityOf[msg.sender];
        if (id.root == bytes32(0)) revert NotRegistered();
        _consume(
            msg.sender, msg.sender, keccak256(abi.encode(ROTATE_TYPEHASH, newPubSeed, newRoot)), oldLeaf, oldSig
        );
        _install(msg.sender, newPubSeed, newRoot, id.generation + 1, sig0);
        emit Rotated(msg.sender, id.root, newRoot, newPubSeed);
    }

    function _install(address account, bytes32 pubSeed, bytes32 root, uint32 generation, bytes calldata sig0)
        private
    {
        if (root == bytes32(0) || pubSeed == bytes32(0)) revert InvalidKey();
        if (accountOfRoot[root] != address(0)) revert RootTaken();
        accountOfRoot[root] = account;
        identityOf[account] = Identity(pubSeed, root, uint64(block.timestamp), generation);
        _consume(account, account, keccak256(abi.encode(REGISTER_TYPEHASH, pubSeed, root)), 0, sig0);
    }

    // ------------------------------------------------------------------ consommation d'une feuille

    /// @notice Vérifie la signature de `payload` par la feuille `leaf` de `account` et brûle la
    ///         feuille. Le message signé désigne `msg.sender` comme consommateur.
    /// @return root racine sous laquelle la signature a été vérifiée
    function consume(address account, bytes32 payload, uint256 leaf, bytes calldata sig)
        external
        returns (bytes32 root)
    {
        return _consume(msg.sender, account, payload, leaf, sig);
    }

    /// @notice Preuve de possession sans courbe elliptique : `msg.sender` signe un défi avec sa
    ///         prochaine feuille. N'importe qui peut relire l'événement.
    function prove(bytes32 challenge, uint256 leaf, bytes calldata sig) external {
        bytes32 root =
            _consume(msg.sender, msg.sender, keccak256(abi.encode(PROOF_TYPEHASH, challenge)), leaf, sig);
        emit Proved(msg.sender, root, leaf, challenge);
    }

    function _consume(address consumer, address account, bytes32 payload, uint256 leaf, bytes calldata sig)
        private
        returns (bytes32 root)
    {
        Identity memory id = identityOf[account];
        root = id.root;
        if (root == bytes32(0)) revert NotRegistered();
        if (leaf >= LEAVES) revert InvalidLeaf();
        uint256 used = usedLeaves[root];
        if (used & (1 << leaf) != 0) revert LeafUsed();
        if (sig.length != XMSS.SIGNATURE_LENGTH) revert InvalidSignature();
        bytes32 digest = messageDigest(consumer, account, root, leaf, payload);
        if (XMSS.rootFromSig(digest, id.pubSeed, leaf, sig) != root) revert InvalidSignature();
        usedLeaves[root] = used | (1 << leaf);
        emit LeafConsumed(account, root, leaf, consumer, payload);
    }

    // ------------------------------------------------------------------ vues

    function messageDigest(address consumer, address account, bytes32 root, uint256 leaf, bytes32 payload)
        public
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode(MESSAGE_TYPEHASH, block.chainid, address(this), consumer, account, root, leaf, payload)
        );
    }

    /// @notice Vérification pure d'une signature contre une clé publique (SEED, racine) donnée.
    ///         Ne lit aucun état : sert à re-vérifier une attestation passée (lancement, preuve).
    function verify(
        bytes32 pubSeed,
        bytes32 root,
        address consumer,
        address account,
        uint256 leaf,
        bytes32 payload,
        bytes calldata sig
    ) external view returns (bool) {
        if (leaf >= LEAVES || sig.length != XMSS.SIGNATURE_LENGTH) return false;
        return XMSS.rootFromSig(messageDigest(consumer, account, root, leaf, payload), pubSeed, leaf, sig) == root;
    }

    function isLeafUsed(bytes32 root, uint256 leaf) external view returns (bool) {
        return leaf < LEAVES && usedLeaves[root] & (1 << leaf) != 0;
    }

    /// @notice Première feuille libre de l'arbre courant de `account` (256 = arbre épuisé).
    function nextLeaf(address account) external view returns (uint256 leaf) {
        uint256 used = usedLeaves[identityOf[account].root];
        while (leaf < LEAVES && used & (1 << leaf) != 0) {
            unchecked {
                ++leaf;
            }
        }
    }
}
