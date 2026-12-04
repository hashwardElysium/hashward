// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Base, MockQuote} from "./Base.sol";
import {QuantumVault} from "../contracts/QuantumVault.sol";
import {QuantumVaultFactory} from "../contracts/QuantumVaultFactory.sol";
import {QuantumPool} from "../contracts/QuantumPool.sol";
import {PQSign} from "./utils/PQSign.sol";

contract VaultTest is Base {
    QuantumVault internal v;
    MockQuote internal erc;
    uint256 internal deadline;

    function setUp() public override {
        super.setUp();
        v = _createVault(alice, "a");
        erc = new MockQuote();
        deadline = block.timestamp + 1 hours;
        vm.prank(alice);
        (bool ok,) = address(v).call{value: 10 ether}("");
        assertTrue(ok);
        erc.mint(address(v), 500e18);
    }

    function _wd(address token, address to, uint256 amount, uint256 keyIdx) internal view returns (bytes memory) {
        return PQSign.wotsSign(
            "a", keyIdx, v.withdrawDigest(v.nonce(), token, to, amount, deadline, PQSign.keyHash("a", keyIdx + 1))
        );
    }

    function test_create_isDeterministic_onePerWallet() public {
        assertEq(factory.vaultOf(alice), address(v));
        assertEq(factory.predictVault(alice), address(v));
        assertTrue(factory.isVault(address(v)));
        assertEq(v.creator(), alice);
        vm.prank(alice);
        vm.expectRevert(QuantumVaultFactory.VaultExists.selector);
        factory.createVault(bytes32(uint256(1)), bytes32(uint256(2)));
    }

    function test_implementation_and_reinit_areLocked() public {
        vm.expectRevert(QuantumVault.AlreadyInitialized.selector);
        v.initialize(bob, bytes32(uint256(1)), bytes32(uint256(2)));
        QuantumVault impl = QuantumVault(payable(factory.IMPLEMENTATION()));
        vm.expectRevert(QuantumVault.AlreadyInitialized.selector);
        impl.initialize(bob, bytes32(uint256(1)), bytes32(uint256(2)));
    }

    function test_withdraw_native_anyoneCanRelay_keyRolls() public {
        bytes memory sig = _wd(address(0), bob, 4 ether, 0);
        uint256 before = bob.balance;
        vm.prank(carol); // relayeur quelconque
        v.withdraw(address(0), bob, 4 ether, deadline, PQSign.keyHash("a", 1), sig);
        assertEq(bob.balance, before + 4 ether);
        assertEq(v.nonce(), 1);
        assertEq(v.pubKeyHash(), PQSign.keyHash("a", 1));
        // la clé suivante signe le retrait suivant
        bytes memory sig2 = _wd(address(erc), bob, 500e18, 1);
        v.withdraw(address(erc), bob, 500e18, deadline, PQSign.keyHash("a", 2), sig2);
        assertEq(erc.balanceOf(bob), 500e18);
    }

    function test_withdraw_revert_replay_tamper_expiry() public {
        bytes memory sig = _wd(address(0), bob, 4 ether, 0);
        bytes32 next = PQSign.keyHash("a", 1);
        // paramètre modifié par le relayeur
        vm.expectRevert(QuantumVault.InvalidSignature.selector);
        v.withdraw(address(0), carol, 4 ether, deadline, next, sig);
        vm.expectRevert(QuantumVault.InvalidSignature.selector);
        v.withdraw(address(0), bob, 5 ether, deadline, next, sig);
        vm.expectRevert(QuantumVault.InvalidSignature.selector);
        v.withdraw(address(0), bob, 4 ether, deadline, PQSign.keyHash("a", 9), sig);
        // clé suivante invalide
        bytes32 cur = v.pubKeyHash();
        vm.expectRevert(QuantumVault.InvalidKey.selector);
        v.withdraw(address(0), bob, 4 ether, deadline, cur, sig);
        // rejeu
        v.withdraw(address(0), bob, 4 ether, deadline, next, sig);
        vm.expectRevert(QuantumVault.InvalidKey.selector); // la clé désignée est déjà la clé courante
        v.withdraw(address(0), bob, 4 ether, deadline, next, sig);
        vm.expectRevert(QuantumVault.InvalidSignature.selector);
        v.withdraw(address(0), bob, 4 ether, deadline, PQSign.keyHash("a", 2), sig);
        // expiré
        bytes memory sig2 = _wd(address(0), bob, 1 ether, 1);
        vm.warp(deadline + 1);
        vm.expectRevert(QuantumVault.Expired.selector);
        v.withdraw(address(0), bob, 1 ether, deadline, PQSign.keyHash("a", 2), sig2);
    }

    function test_noEcdsaPath_creatorHasNoRights() public {
        // le créateur ne peut rien sortir sans signature post-quantique
        vm.prank(alice);
        vm.expectRevert(QuantumVault.InvalidSignature.selector);
        v.withdraw(address(0), alice, 1 ether, deadline, PQSign.keyHash("a", 1), new bytes(2176));
    }

    function test_recover_replacesMainKey() public {
        bytes32 newMain = PQSign.keyHash("a", 50);
        bytes32 nextRec = PQSign.keyHash("a-rec", 1);
        bytes memory sig =
            PQSign.wotsSign("a-rec", 0, v.recoverDigest(v.nonce(), newMain, nextRec, deadline));
        v.recover(newMain, nextRec, deadline, sig);
        assertEq(v.pubKeyHash(), newMain);
        assertEq(v.recoveryKeyHash(), nextRec);
        assertEq(v.recoveries(), 1);
        // l'ancienne clé principale ne signe plus
        bytes memory old = _wd(address(0), bob, 1 ether, 0);
        vm.expectRevert(QuantumVault.InvalidSignature.selector);
        v.withdraw(address(0), bob, 1 ether, deadline, PQSign.keyHash("a", 1), old);
        // la clé de secours est à usage unique
        vm.expectRevert(QuantumVault.InvalidSignature.selector);
        v.recover(PQSign.keyHash("a", 51), PQSign.keyHash("a-rec", 2), deadline, sig);
    }

    // ---------------------------------------------------------------- pool

    function test_pool_deposit_rewards_withdrawOnlyWithSignature() public {
        bytes32 posA = PQSign.keyHash("pa", 0);
        bytes32 posB = PQSign.keyHash("pb", 0);
        vm.prank(alice);
        pool.deposit{value: 30 ether}(posA);
        vm.prank(bob);
        pool.deposit{value: 10 ether}(posB);
        assertEq(pool.depositors(), 2);
        pool.notifyReward{value: 4 ether}();
        assertEq(pool.claimable(posA), 3 ether);
        assertEq(pool.claimable(posB), 1 ether);

        bytes32 next = PQSign.keyHash("pa", 1);
        bytes memory sig = PQSign.wotsSign("pa", 0, pool.withdrawDigest(posA, 0, carol, 20 ether, deadline, next));
        // mauvais destinataire : refusé
        vm.expectRevert(QuantumPool.InvalidSignature.selector);
        pool.withdraw(posA, bob, 20 ether, deadline, next, sig);
        uint256 before = carol.balance;
        pool.withdraw(posA, carol, 20 ether, deadline, next, sig);
        assertEq(carol.balance, before + 23 ether);
        assertEq(pool.totalDeposits(), 20 ether);
        // rejeu refusé
        vm.expectRevert(QuantumPool.InvalidKey.selector);
        pool.withdraw(posA, carol, 20 ether, deadline, next, sig);
        vm.expectRevert(QuantumPool.InvalidSignature.selector);
        pool.withdraw(posA, carol, 5 ether, deadline, PQSign.keyHash("pa", 5), sig);
        // les deux positions pèsent maintenant 10 chacune
        pool.notifyReward{value: 2 ether}();
        assertEq(pool.claimable(posA), 1 ether);
        assertEq(pool.claimable(posB), 2 ether);
        // montant 0 = réclamer seulement
        bytes32 next2 = PQSign.keyHash("pa", 2);
        bytes memory sig2 = PQSign.wotsSign("pa", 1, pool.withdrawDigest(posA, 1, carol, 0, deadline, next2));
        pool.withdraw(posA, carol, 0, deadline, next2, sig2);
        assertEq(carol.balance, before + 24 ether);
    }

    function test_pool_rewardsWhileEmpty_goToFirstDepositors() public {
        pool.notifyReward{value: 1 ether}();
        assertEq(pool.unallocated(), 1 ether);
        bytes32 posA = PQSign.keyHash("pa", 0);
        vm.prank(alice);
        pool.deposit{value: 5 ether}(posA);
        pool.notifyReward{value: 1 ether}();
        assertEq(pool.claimable(posA), 2 ether);
        vm.expectRevert(QuantumPool.Insufficient.selector);
        pool.withdraw(posA, carol, 6 ether, deadline, bytes32(uint256(1)), new bytes(2176));
    }
}
