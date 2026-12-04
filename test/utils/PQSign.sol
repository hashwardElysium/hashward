// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";

/// @notice Signataire de test WOTS+ / XMSS, écrit naïvement (sans assembleur) à partir de la
///         RFC 8391. Sert d'implémentation indépendante face à contracts/lib/.
library PQSign {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    struct Id {
        bytes32 skSeed;
        bytes32 pubSeed;
        bytes32 root;
        bytes32[] leaves;
    }

    function prf(bytes32 key, bytes32 m) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(bytes32(uint256(3)), key, m));
    }

    function f(bytes32 key, bytes32 m) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(bytes32(0), key, m));
    }

    function adrs(uint256 typ, uint256 ots, uint256 a, uint256 b, uint256 km) internal pure returns (bytes32) {
        return bytes32((typ << 128) | (ots << 96) | (a << 64) | (b << 32) | km);
    }

    function chain(bytes32 x, uint256 start, uint256 steps, bytes32 seed, uint256 chainIdx, uint256 ots)
        internal
        pure
        returns (bytes32)
    {
        for (uint256 j = start; j < start + steps; ++j) {
            bytes32 key = prf(seed, adrs(0, ots, chainIdx, j, 0));
            bytes32 bm = prf(seed, adrs(0, ots, chainIdx, j, 1));
            x = f(key, x ^ bm);
        }
        return x;
    }

    function digits(bytes32 messageHash) internal pure returns (uint256[67] memory d) {
        uint256 csum;
        for (uint256 i; i < 64; ++i) {
            d[i] = (uint256(messageHash) >> (252 - 4 * i)) & 0xf;
            csum += 15 - d[i];
        }
        d[64] = (csum >> 8) & 0xf;
        d[65] = (csum >> 4) & 0xf;
        d[66] = csum & 0xf;
    }

    function chains(bytes32 skSeed, bytes32 pubSeed, bytes32 messageHash, uint256 ots)
        internal
        pure
        returns (bytes memory sig)
    {
        uint256[67] memory d = digits(messageHash);
        for (uint256 i; i < 67; ++i) {
            sig = abi.encodePacked(sig, chain(prf(skSeed, bytes32(i)), 0, d[i], pubSeed, i, ots));
        }
    }

    // ------------------------------------------------------------------ clé autonome (vault, pool)

    function sk(string memory family, uint256 i) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked("sk", family, i));
    }

    function pub(string memory family, uint256 i) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked("pub", family, i));
    }

    function pkHash(bytes32 skSeed, bytes32 pubSeed, uint256 ots) internal pure returns (bytes32) {
        bytes memory buf = abi.encodePacked(pubSeed);
        for (uint256 i; i < 67; ++i) {
            buf = abi.encodePacked(buf, chain(prf(skSeed, bytes32(i)), 0, 15, pubSeed, i, ots));
        }
        return keccak256(buf);
    }

    function keyHash(string memory family, uint256 i) internal pure returns (bytes32) {
        return pkHash(sk(family, i), pub(family, i), 0);
    }

    function wotsSign(string memory family, uint256 i, bytes32 digest) internal pure returns (bytes memory) {
        return abi.encodePacked(pub(family, i), chains(sk(family, i), pub(family, i), digest, 0));
    }

    // ------------------------------------------------------------------ identité (arbre)

    function load(uint256 n) internal view returns (Id memory id) {
        string memory json = vm.readFile("test/vectors/xmss.json");
        string memory p = string.concat(".identities[", vm.toString(n), "]");
        id.skSeed = vm.parseJsonBytes32(json, string.concat(p, ".skSeed"));
        id.pubSeed = vm.parseJsonBytes32(json, string.concat(p, ".pubSeed"));
        id.root = vm.parseJsonBytes32(json, string.concat(p, ".root"));
        id.leaves = vm.parseJsonBytes32Array(json, string.concat(p, ".leaves"));
    }

    function leafSk(bytes32 skSeed, uint256 leaf) internal pure returns (bytes32) {
        return prf(skSeed, adrs(0, leaf, 0, 0, 0));
    }

    function randHash(bytes32 l, bytes32 r, bytes32 seed, uint256 k, uint256 index) internal pure returns (bytes32) {
        bytes32 key = prf(seed, adrs(2, 0, k, index, 0));
        bytes32 bm0 = prf(seed, adrs(2, 0, k, index, 1));
        bytes32 bm1 = prf(seed, adrs(2, 0, k, index, 2));
        return keccak256(abi.encodePacked(bytes32(uint256(1)), key, l ^ bm0, r ^ bm1));
    }

    function xmssSign(Id memory id, uint256 leaf, bytes32 digest) internal pure returns (bytes memory sig) {
        sig = chains(leafSk(id.skSeed, leaf), id.pubSeed, digest, leaf);
        bytes32[] memory nodes = id.leaves;
        uint256 n = nodes.length;
        for (uint256 k; k < 8; ++k) {
            sig = abi.encodePacked(sig, nodes[(leaf >> k) ^ 1]);
            n /= 2;
            bytes32[] memory next = new bytes32[](n);
            for (uint256 j; j < n; ++j) {
                next[j] = randHash(nodes[2 * j], nodes[2 * j + 1], id.pubSeed, k, j);
            }
            nodes = next;
        }
        require(nodes[0] == id.root, "PQSign: root mismatch");
    }
}
