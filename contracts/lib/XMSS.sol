// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {WOTSPlus} from "./WOTSPlus.sol";

/// @title XMSS
/// @notice Arbre de Merkle de clés WOTS+ à usage unique (RFC 8391 §4.1), keccak256.
/// @dev Hauteur h = 8 : 256 clés par identité. La clé publique est (SEED, racine).
///
///      Feuille i  = engagement de la clé WOTS+ numéro i (voir WOTSPlus.sol, adresse OTS = i).
///      Nœud (RFC 8391 algorithme 7, RAND_HASH), adresse d'arbre type = 2, hauteur k, indice j :
///        KEY = PRF(SEED, ADRS km = 0), BM0 = PRF(SEED, ADRS km = 1), BM1 = PRF(SEED, ADRS km = 2)
///        nœud = H(KEY, (gauche XOR BM0) || (droite XOR BM1))
///
///      Signature : sig_0 … sig_66 || auth_0 … auth_{h-1}  = 2144 + 32·h octets (2400 pour h = 8).
library XMSS {
    uint256 internal constant HEIGHT = 8;
    uint256 internal constant SIGNATURE_LENGTH = 2400; // 2144 + 8 × 32

    /// @notice RFC 8391 algorithme 13 (XMSS_rootFromSig). La signature est valide si le résultat
    ///         est égal à la racine enregistrée.
    /// @dev `sig.length` doit valoir SIGNATURE_LENGTH et `leaf` < 256 : à vérifier par l'appelant.
    function rootFromSig(bytes32 messageHash, bytes32 seed, uint256 leaf, bytes calldata sig)
        internal
        pure
        returns (bytes32 node)
    {
        uint256 off;
        assembly ("memory-safe") {
            off := sig.offset
        }
        node = WOTSPlus.pkHash(messageHash, seed, leaf, off);
        assembly ("memory-safe") {
            // ptr .. +0x60 : tampon PRF ; ptr + 0x60 .. +0xe0 : tampon H = toByte(1,32) || KEY || G || D
            let ptr := mload(0x40)
            mstore(ptr, 3)
            mstore(add(ptr, 0x20), seed)
            mstore(add(ptr, 0x60), 1)
            let auth := add(off, 2144)
            for { let k := 0 } lt(k, 8) { k := add(k, 1) } {
                // adresse d'arbre : type = 2, hauteur k, indice du nœud calculé (niveau k + 1)
                let adrs := or(shl(128, 2), or(shl(64, k), shl(32, shr(add(k, 1), leaf))))
                let sibling := calldataload(add(auth, shl(5, k)))
                let l := node
                let r := sibling
                if and(shr(k, leaf), 1) {
                    l := sibling
                    r := node
                }
                mstore(add(ptr, 0x40), adrs)
                mstore(add(ptr, 0x80), keccak256(ptr, 0x60)) // KEY
                mstore(add(ptr, 0x40), or(adrs, 1))
                mstore(add(ptr, 0xa0), xor(l, keccak256(ptr, 0x60)))
                mstore(add(ptr, 0x40), or(adrs, 2))
                mstore(add(ptr, 0xc0), xor(r, keccak256(ptr, 0x60)))
                node := keccak256(add(ptr, 0x60), 0x80)
            }
        }
    }
}
