// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {WOTSPlus} from "../contracts/lib/WOTSPlus.sol";
import {XMSS} from "../contracts/lib/XMSS.sol";
import {PQSign} from "./utils/PQSign.sol";

contract Harness {
    function wots(bytes32 m, bytes calldata sig) external pure returns (bytes32) {
        return WOTSPlus.pubKeyHashFromSig(m, sig);
    }

    function xmss(bytes32 m, bytes32 seed, uint256 leaf, bytes calldata sig) external pure returns (bytes32) {
        return XMSS.rootFromSig(m, seed, leaf, sig);
    }
}

contract CryptoTest is Test {
    Harness internal h = new Harness();

    // ---------------------------------------------------------------- WOTS+ autonome

    function test_wots_vectors_matchTypeScript() public view {
        string memory json = vm.readFile("test/vectors/wots.json");
        bytes32[] memory messages = vm.parseJsonBytes32Array(json, ".messages");
        bytes32[] memory pkHashes = vm.parseJsonBytes32Array(json, ".pubKeyHashes");
        bytes[] memory sigs = vm.parseJsonBytesArray(json, ".signatures");
        assertEq(messages.length, 12);
        for (uint256 i; i < messages.length; ++i) {
            assertEq(h.wots(messages[i], sigs[i]), pkHashes[i], "vector rejected");
        }
    }

    function testFuzz_wots_roundTrip(uint256 i, bytes32 message) public view {
        assertEq(h.wots(message, PQSign.wotsSign("f", i, message)), PQSign.keyHash("f", i));
    }

    function testFuzz_wots_rejects_otherMessage(bytes32 message, bytes32 other) public view {
        vm.assume(other != message);
        assertTrue(h.wots(other, PQSign.wotsSign("f", 1, message)) != PQSign.keyHash("f", 1));
    }

    function testFuzz_wots_rejects_flippedBit(bytes32 message, uint256 pos) public view {
        bytes memory sig = PQSign.wotsSign("f", 2, message);
        pos = bound(pos, 0, sig.length * 8 - 1);
        sig[pos / 8] = bytes1(uint8(sig[pos / 8]) ^ uint8(1 << (pos % 8)));
        assertTrue(h.wots(message, sig) != PQSign.keyHash("f", 2));
    }

    // ---------------------------------------------------------------- XMSS

    function test_xmss_vectors_matchTypeScript() public view {
        string memory json = vm.readFile("test/vectors/xmss.json");
        for (uint256 n; n < 3; ++n) {
            PQSign.Id memory id = PQSign.load(n);
            string memory p = string.concat(".identities[", vm.toString(n), "]");
            uint256[] memory leaves = vm.parseJsonUintArray(json, string.concat(p, ".sigLeaves"));
            bytes32[] memory messages = vm.parseJsonBytes32Array(json, string.concat(p, ".messages"));
            bytes[] memory sigs = vm.parseJsonBytesArray(json, string.concat(p, ".signatures"));
            for (uint256 i; i < leaves.length; ++i) {
                // le contrat accepte la signature produite en TypeScript
                assertEq(h.xmss(messages[i], id.pubSeed, leaves[i], sigs[i]), id.root, "vector rejected");
                // et le signataire Solidity de test produit exactement les mêmes octets
                assertEq(keccak256(PQSign.xmssSign(id, leaves[i], messages[i])), keccak256(sigs[i]), "sig mismatch");
            }
        }
    }

    function test_xmss_leafIsBoundToItsIndex() public view {
        PQSign.Id memory id = PQSign.load(0);
        // la feuille i du fichier est bien l'engagement de la clé WOTS+ d'adresse OTS i
        for (uint256 i; i < 256; i += 51) {
            assertEq(PQSign.pkHash(PQSign.leafSk(id.skSeed, i), id.pubSeed, i), id.leaves[i]);
        }
    }

    function testFuzz_xmss_roundTrip(uint8 leaf, bytes32 message) public view {
        PQSign.Id memory id = PQSign.load(1);
        assertEq(h.xmss(message, id.pubSeed, leaf, PQSign.xmssSign(id, leaf, message)), id.root);
    }

    function testFuzz_xmss_rejects_otherMessage(uint8 leaf, bytes32 message, bytes32 other) public view {
        vm.assume(other != message);
        PQSign.Id memory id = PQSign.load(1);
        assertTrue(h.xmss(other, id.pubSeed, leaf, PQSign.xmssSign(id, leaf, message)) != id.root);
    }

    function testFuzz_xmss_rejects_otherLeafIndex(uint8 leaf, uint8 claimed, bytes32 message) public view {
        vm.assume(claimed != leaf);
        PQSign.Id memory id = PQSign.load(1);
        assertTrue(h.xmss(message, id.pubSeed, claimed, PQSign.xmssSign(id, leaf, message)) != id.root);
    }

    function testFuzz_xmss_rejects_flippedBit(uint8 leaf, bytes32 message, uint256 pos) public view {
        PQSign.Id memory id = PQSign.load(1);
        bytes memory sig = PQSign.xmssSign(id, leaf, message);
        pos = bound(pos, 0, sig.length * 8 - 1);
        sig[pos / 8] = bytes1(uint8(sig[pos / 8]) ^ uint8(1 << (pos % 8)));
        assertTrue(h.xmss(message, id.pubSeed, leaf, sig) != id.root);
    }

    function test_xmss_rejects_otherSeed() public view {
        PQSign.Id memory id = PQSign.load(0);
        bytes32 m = keccak256("m");
        assertTrue(h.xmss(m, PQSign.load(1).pubSeed, 3, PQSign.xmssSign(id, 3, m)) != id.root);
    }

    function test_gas_xmssVerify() public {
        PQSign.Id memory id = PQSign.load(0);
        bytes32 m = keccak256("gas");
        bytes memory sig = PQSign.xmssSign(id, 9, m);
        uint256 g = gasleft();
        h.xmss(m, id.pubSeed, 9, sig);
        emit log_named_uint("xmss verify gas (call)", g - gasleft());
    }
}
