// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title WOTSPlus
/// @notice Vérification WOTS+ (RFC 8391, section 3.1) avec keccak256 à la place de SHA-2/SHAKE.
/// @dev Paramètres : n = 32, w = 16, len1 = 64, len2 = 3, len = 67.
///
///      Fonctions de hachage (RFC 8391 §5.1, hash remplacé par keccak256) :
///        F(KEY, M)   = keccak256(toByte(0, 32) || KEY || M)
///        H(KEY, M)   = keccak256(toByte(1, 32) || KEY || M)      (nœuds d'arbre, voir XMSS.sol)
///        PRF(KEY, M) = keccak256(toByte(3, 32) || KEY || M)
///
///      Chaîne (RFC 8391 §3.1.2, algorithme 2), pour chaque pas d'indice `j` de la chaîne `i` de la
///      clé à usage unique numéro `ots` :
///        ADRS = adresse OTS (layer = tree = type = 0, ots, chain = i, hash = j)
///        KEY  = PRF(SEED, ADRS avec keyAndMask = 0)
///        BM   = PRF(SEED, ADRS avec keyAndMask = 1)
///        x    = F(KEY, x XOR BM)
///
///      Engagement de clé publique : keccak256(SEED || pk_0 || … || pk_66). La RFC compresse la
///      clé WOTS+ avec un L-tree ; ici un hachage de la concaténation le remplace (même choix que
///      SPHINCS+). C'est, avec le hash et l'absence d'aléa de message (les messages signés sont
///      des condensés typés), le seul écart avec la RFC.
library WOTSPlus {
    uint256 internal constant LEN = 67;
    /// @dev Signature autonome (vault, pool) : SEED || sig_0 … sig_66.
    uint256 internal constant SIGNATURE_LENGTH = 2176;
    /// @dev Partie WOTS+ d'une signature d'identité : sig_0 … sig_66 (le SEED est celui de l'identité).
    uint256 internal constant CHAINS_LENGTH = 2144;

    /// @notice Clé autonome : la signature porte son propre SEED, l'adresse OTS vaut 0.
    /// @dev `sig.length` doit valoir SIGNATURE_LENGTH : à vérifier par l'appelant.
    function pubKeyHashFromSig(bytes32 messageHash, bytes calldata sig) internal pure returns (bytes32) {
        uint256 off;
        bytes32 seed;
        assembly ("memory-safe") {
            seed := calldataload(sig.offset)
            off := add(sig.offset, 0x20)
        }
        return pkHash(messageHash, seed, 0, off);
    }

    /// @notice RFC 8391 algorithme 6 (WOTS_pkFromSig) puis engagement de la clé publique.
    /// @param seed SEED public
    /// @param ots  numéro de la clé à usage unique (adresse OTS), < 2^32
    /// @param sigOffset position en calldata de sig_0 (67 mots de 32 octets à la suite)
    function pkHash(bytes32 messageHash, bytes32 seed, uint256 ots, uint256 sigOffset)
        internal
        pure
        returns (bytes32 h)
    {
        assembly ("memory-safe") {
            // Mémoire de travail au-delà du pointeur libre (non allouée, usage temporaire) :
            //   ptr        .. +0x60 : tampon PRF = toByte(3,32) || SEED || ADRS
            //   ptr + 0x60 .. +0xc0 : tampon F   = toByte(0,32) || KEY  || M
            //   ptr + 0xc0 .. +0x940: SEED || pk_0 … pk_66
            let ptr := mload(0x40)
            mstore(ptr, 3)
            mstore(add(ptr, 0x20), seed)
            mstore(add(ptr, 0x60), 0)
            let out := add(ptr, 0xc0)
            mstore(out, seed)
            let adrsOts := shl(96, and(ots, 0xffffffff))

            let csum := 0
            for { let i := 0 } lt(i, 67) { i := add(i, 1) } {
                // Chiffre base 16 numéro i : 64 chiffres du message (poids fort d'abord),
                // puis 3 chiffres de la somme de contrôle (RFC 8391 algorithme 5).
                let d
                switch lt(i, 64)
                case 1 {
                    d := and(shr(sub(252, shl(2, i)), messageHash), 0xf)
                    csum := add(csum, sub(15, d))
                }
                default { d := and(shr(shl(2, sub(66, i)), csum), 0xf) }

                let v := calldataload(add(sigOffset, shl(5, i)))
                let adrsChain := or(adrsOts, shl(64, i))
                // chain(sig_i, d, 15 - d) : pas d'indices d … 14
                for {} lt(d, 15) { d := add(d, 1) } {
                    let adrs := or(adrsChain, shl(32, d))
                    mstore(add(ptr, 0x40), adrs)
                    mstore(add(ptr, 0x80), keccak256(ptr, 0x60)) // KEY
                    mstore(add(ptr, 0x40), or(adrs, 1))
                    mstore(add(ptr, 0xa0), xor(v, keccak256(ptr, 0x60))) // x XOR BM
                    v := keccak256(add(ptr, 0x60), 0x60)
                }
                mstore(add(out, shl(5, add(i, 1))), v)
            }
            h := keccak256(out, 2176)
        }
    }
}
