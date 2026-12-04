// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Base} from "./Base.sol";
import {PQIdentityRegistry} from "../contracts/PQIdentityRegistry.sol";
import {PQSign} from "./utils/PQSign.sol";

contract RegistryTest is Base {
    function test_register_bindsWalletAndRoot_burnsLeaf0() public view {
        (bytes32 seed, bytes32 root, uint64 at, uint32 gen) = registry.identityOf(alice);
        assertEq(seed, idA.pubSeed);
        assertEq(root, idA.root);
        assertEq(at, block.timestamp);
        assertEq(gen, 0);
        assertEq(registry.accountOfRoot(idA.root), alice);
        assertTrue(registry.isLeafUsed(idA.root, 0));
        assertEq(registry.nextLeaf(alice), 1);
        assertEq(registry.identityCount(), 1);
    }

    function test_register_revert_twice() public {
        bytes32 payload = keccak256(abi.encode(registry.REGISTER_TYPEHASH(), idB.pubSeed, idB.root));
        bytes memory sig = _idSig(idB, alice, alice, 0, payload);
        vm.prank(alice);
        vm.expectRevert(PQIdentityRegistry.AlreadyRegistered.selector);
        registry.register(idB.pubSeed, idB.root, sig);
    }

    function test_register_revert_someoneElsesRoot() public {
        // bob rejoue la signature d'enregistrement d'une identité signée pour carol
        bytes32 payload = keccak256(abi.encode(registry.REGISTER_TYPEHASH(), idB.pubSeed, idB.root));
        bytes memory sigForCarol = _idSig(idB, carol, carol, 0, payload);
        vm.prank(bob);
        vm.expectRevert(PQIdentityRegistry.InvalidSignature.selector);
        registry.register(idB.pubSeed, idB.root, sigForCarol);
    }

    function test_register_revert_rootTaken() public {
        bytes32 payload = keccak256(abi.encode(registry.REGISTER_TYPEHASH(), idA.pubSeed, idA.root));
        bytes memory sig = _idSig(idA, bob, bob, 0, payload);
        vm.prank(bob);
        vm.expectRevert(PQIdentityRegistry.RootTaken.selector);
        registry.register(idA.pubSeed, idA.root, sig);
    }

    function test_register_revert_zero() public {
        vm.prank(bob);
        vm.expectRevert(PQIdentityRegistry.InvalidKey.selector);
        registry.register(bytes32(0), idB.root, new bytes(2400));
    }

    function test_consume_byConsumer_thenReplayFails() public {
        bytes32 payload = keccak256("hello");
        bytes memory sig = _idSig(idA, address(this), alice, 5, payload);
        assertEq(registry.consume(alice, payload, 5, sig), idA.root);
        assertTrue(registry.isLeafUsed(idA.root, 5));
        vm.expectRevert(PQIdentityRegistry.LeafUsed.selector);
        registry.consume(alice, payload, 5, sig);
    }

    function test_consume_revert_wrongConsumer() public {
        bytes32 payload = keccak256("hello");
        bytes memory sig = _idSig(idA, address(this), alice, 5, payload);
        vm.prank(bob); // la signature désigne ce contrat de test, pas bob
        vm.expectRevert(PQIdentityRegistry.InvalidSignature.selector);
        registry.consume(alice, payload, 5, sig);
        assertFalse(registry.isLeafUsed(idA.root, 5));
    }

    function test_consume_revert_wrongPayload_wrongLeaf_badLength_unregistered() public {
        bytes32 payload = keccak256("hello");
        bytes memory sig = _idSig(idA, address(this), alice, 5, payload);
        vm.expectRevert(PQIdentityRegistry.InvalidSignature.selector);
        registry.consume(alice, keccak256("other"), 5, sig);
        vm.expectRevert(PQIdentityRegistry.InvalidSignature.selector);
        registry.consume(alice, payload, 6, sig);
        vm.expectRevert(PQIdentityRegistry.InvalidLeaf.selector);
        registry.consume(alice, payload, 256, sig);
        vm.expectRevert(PQIdentityRegistry.InvalidSignature.selector);
        registry.consume(alice, payload, 5, new bytes(2399));
        vm.expectRevert(PQIdentityRegistry.NotRegistered.selector);
        registry.consume(bob, payload, 5, sig);
    }

    function test_verify_isPure_andDoesNotBurn() public view {
        bytes32 payload = keccak256("hello");
        bytes memory sig = _idSig(idA, address(this), alice, 7, payload);
        assertTrue(registry.verify(idA.pubSeed, idA.root, address(this), alice, 7, payload, sig));
        assertFalse(registry.verify(idA.pubSeed, idA.root, bob, alice, 7, payload, sig));
        assertFalse(registry.verify(idA.pubSeed, idA.root, address(this), alice, 256, payload, sig));
        assertFalse(registry.isLeafUsed(idA.root, 7));
    }

    function test_prove() public {
        bytes32 challenge = keccak256("nonce");
        bytes32 payload = keccak256(abi.encode(registry.PROOF_TYPEHASH(), challenge));
        bytes memory sig = _idSig(idA, alice, alice, 1, payload);
        vm.expectEmit();
        emit PQIdentityRegistry.Proved(alice, idA.root, 1, challenge);
        vm.prank(alice);
        registry.prove(challenge, 1, sig);
        assertEq(registry.nextLeaf(alice), 2);
    }

    function test_rotate_installsNewTree_oldRootStaysOwned() public {
        bytes32 rot = keccak256(abi.encode(registry.ROTATE_TYPEHASH(), idB.pubSeed, idB.root));
        bytes memory oldSig = _idSig(idA, alice, alice, 255, rot);
        bytes32 reg = keccak256(abi.encode(registry.REGISTER_TYPEHASH(), idB.pubSeed, idB.root));
        bytes memory sig0 = _idSig(idB, alice, alice, 0, reg);
        vm.prank(alice);
        registry.rotate(idB.pubSeed, idB.root, 255, oldSig, sig0);

        (, bytes32 root,, uint32 gen) = registry.identityOf(alice);
        assertEq(root, idB.root);
        assertEq(gen, 1);
        assertEq(registry.accountOfRoot(idA.root), alice);
        assertEq(registry.accountOfRoot(idB.root), alice);
        assertEq(registry.nextLeaf(alice), 1);
        // l'ancien arbre ne signe plus rien
        bytes32 payload = keccak256("late");
        bytes memory late = _idSig(idA, address(this), alice, 9, payload);
        vm.expectRevert(PQIdentityRegistry.InvalidSignature.selector);
        registry.consume(alice, payload, 9, late);
    }

    function test_rotate_revert_withoutOldTreeSignature() public {
        bytes32 reg = keccak256(abi.encode(registry.REGISTER_TYPEHASH(), idB.pubSeed, idB.root));
        bytes memory sig0 = _idSig(idB, alice, alice, 0, reg);
        vm.prank(alice);
        vm.expectRevert(PQIdentityRegistry.InvalidSignature.selector);
        registry.rotate(idB.pubSeed, idB.root, 255, sig0, sig0);
    }
}
