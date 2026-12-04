// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Base, MockQuote} from "./Base.sol";
import {PQLaunchpad} from "../contracts/PQLaunchpad.sol";
import {PQIdentityRegistry} from "../contracts/PQIdentityRegistry.sol";
import {LaunchToken} from "../contracts/LaunchToken.sol";
import {QuantumVault} from "../contracts/QuantumVault.sol";
import {RevenueRouter} from "../contracts/RevenueRouter.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {PQSign} from "./utils/PQSign.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";

contract LaunchpadTest is Base {
    address internal constant DEAD = 0x000000000000000000000000000000000000dEaD;

    // ---------------------------------------------------------------- lancement

    function test_launch_tokenAddressCommitsToLeaf_leafBurned() public {
        PQLaunchpad.LaunchParams memory p = _params("Alpha", address(0), 0, 0);
        address predicted = pad.predictToken(alice, idA.root, 1, p.salt);
        address token = _launch(alice, idA, 1, p);
        assertEq(token, predicted);
        assertTrue(registry.isLeafUsed(idA.root, 1));
        assertEq(pad.tokenCount(), 1);

        (address creator, address quote, int24 gradTick, bool tokenIs0, uint8 flags, uint8 leaf,,, bytes32 root, uint24 fee) =
            pad.launches(token);
        assertEq(creator, alice);
        assertEq(quote, address(0));
        assertEq(gradTick, GRAD_TICK);
        assertEq(fee, 10_000);
        assertFalse(tokenIs0);
        assertEq(flags, 0);
        assertEq(leaf, 1);
        assertEq(root, idA.root);

        LaunchToken t = LaunchToken(token);
        assertEq(t.name(), "Alpha");
        assertEq(t.totalSupply(), 1_000_000_000e18);
        // toute la supply est dans le pool (à la poussière d'arrondi près, bloquée dans le launchpad)
        assertLt(t.balanceOf(address(pad)), 1e12);
        assertGt(t.balanceOf(address(pm)), 999_999_999e18);
        assertEq(pad.currentTick(token), GRAD_TICK - 27_727);
        assertFalse(pad.isGraduated(token));
    }

    function test_launch_attestation_canBeReverifiedByAnyone() public {
        PQLaunchpad.LaunchParams memory p = _params("Alpha", address(0), 0, 0);
        (address token, bytes32 payload, bytes memory sig) = _launchSig(alice, idA, 1, p);
        vm.prank(alice);
        pad.launch(p, 1, sig);
        assertTrue(registry.verify(idA.pubSeed, idA.root, address(pad), alice, 1, payload, sig));
        // un champ modifié (le nom) ne vérifie plus
        p.name = "Beta";
        assertFalse(
            registry.verify(idA.pubSeed, idA.root, address(pad), alice, 1, this.payloadOf(token, p), sig)
        );
    }

    function test_launch_revert_tamperedField_otherSender_reusedLeaf_unregistered() public {
        PQLaunchpad.LaunchParams memory p = _params("Alpha", address(0), 0, 0);
        (,, bytes memory sig) = _launchSig(alice, idA, 1, p);

        PQLaunchpad.LaunchParams memory changed = _params("Alpha", address(0), 0, 0);
        changed.uri = "ipfs://other";
        vm.prank(alice);
        vm.expectRevert(PQIdentityRegistry.InvalidSignature.selector);
        pad.launch(changed, 1, sig);

        // bob ne peut pas lancer avec la signature d'alice
        vm.prank(bob);
        vm.expectRevert(PQIdentityRegistry.NotRegistered.selector);
        pad.launch(p, 1, sig);
        _register(bob, idB);
        vm.prank(bob);
        vm.expectRevert(PQIdentityRegistry.InvalidSignature.selector);
        pad.launch(p, 1, sig);

        vm.prank(alice);
        pad.launch(p, 1, sig);
        vm.prank(alice);
        vm.expectRevert(PQIdentityRegistry.LeafUsed.selector);
        pad.launch(p, 1, sig);
    }

    function test_launch_revert_badMeta_flags_quote_value() public {
        PQLaunchpad.LaunchParams memory p = _params("", address(0), 0, 0);
        vm.prank(alice);
        vm.expectRevert(bytes("META"));
        pad.launch(p, 1, "");
        p = _params("A", address(0), 4, 0); // FLAG_SEALED ne se choisit pas
        vm.prank(alice);
        vm.expectRevert(bytes("FLAGS"));
        pad.launch(p, 1, "");
        p = _params("A", address(0xBEEF), 0, 0);
        vm.prank(alice);
        vm.expectRevert(bytes("QUOTE"));
        pad.launch(p, 1, "");
        p = _params("A", address(0), 0, 1 ether);
        vm.prank(alice);
        vm.expectRevert(bytes("VALUE"));
        pad.launch(p, 1, "");
    }

    function test_launch_cannotBeBlockedByPreInitializedPool() public {
        // un tiers ne connaît pas l'aléa : il ne peut viser que d'autres adresses
        PQLaunchpad.LaunchParams memory p = _params("Alpha", address(0), 0, 0);
        address guess = pad.predictToken(alice, idA.root, 1, bytes32(0));
        address real = pad.predictToken(alice, idA.root, 1, p.salt);
        assertTrue(guess != real);
        PoolKey memory k = PoolKey(
            Currency.wrap(address(0)), Currency.wrap(guess), 10_000, 1, IHooks(address(0))
        );
        vm.prank(bob);
        pm.initialize(k, 79228162514264337593543950336);
        assertEq(_launch(alice, idA, 1, p), real);
    }

    function test_launch_customFee_boundsAndPoolKey() public {
        PQLaunchpad.LaunchParams memory p = _params("Fee3", address(0), 0, 0);
        p.fee = 30_000; // 3 %
        address token = _launch(alice, idA, 1, p);
        assertEq(pad.poolKey(token).fee, 30_000);
        // le pool facture bien 3 % : les frais récoltés valent 3 % de l'achat
        vm.deal(bob, 10 ether);
        vm.prank(bob);
        pad.buy{value: 10 ether}(token, 10 ether, 1);
        (uint256 quoteFees,) = pad.collectFees(token);
        assertApproxEqAbs(quoteFees, 0.3 ether, 1e12);

        p = _params("Low", address(0), 0, 0);
        p.fee = 999;
        (,, bytes memory sig) = _launchSig(alice, idA, 2, p);
        vm.prank(alice);
        vm.expectRevert(bytes("FEE"));
        pad.launch(p, 2, sig);
        p.fee = 100_001;
        (,, sig) = _launchSig(alice, idA, 2, p);
        vm.prank(alice);
        vm.expectRevert(bytes("FEE"));
        pad.launch(p, 2, sig);
    }

    // ---------------------------------------------------------------- trading

    function test_devBuy_buy_sell() public {
        address token = _launch(alice, idA, 1, _params("Alpha", address(0), 0, 1 ether));
        LaunchToken t = LaunchToken(token);
        uint256 dev = t.balanceOf(alice);
        assertGt(dev, 0);

        vm.prank(bob);
        uint256 got = pad.buy{value: 2 ether}(token, 2 ether, 1);
        assertEq(t.balanceOf(bob), got);
        assertLt(got, dev * 2); // le prix a monté

        vm.startPrank(bob);
        t.approve(address(pad), got);
        uint256 before = bob.balance;
        uint256 out = pad.sell(token, got, 1);
        vm.stopPrank();
        assertEq(bob.balance, before + out);
        assertLt(out, 2 ether); // 1 % à l'aller et au retour
        assertGt(out, 1.95 ether);
        assertEq(t.balanceOf(bob), 0);
    }

    function test_buy_revert_slippage_value_unknown() public {
        address token = _launch(alice, idA, 1, _params("Alpha", address(0), 0, 0));
        vm.startPrank(bob);
        vm.expectRevert(bytes("SLIPPAGE"));
        pad.buy{value: 1 ether}(token, 1 ether, type(uint256).max);
        vm.expectRevert(bytes("VALUE"));
        pad.buy{value: 1 ether}(token, 2 ether, 0);
        vm.expectRevert(bytes("UNKNOWN"));
        pad.buy{value: 1 ether}(address(0x1234), 1 ether, 0);
        vm.stopPrank();
    }

    function test_graduation_raisesAbout200Hype() public {
        address token = _launch(alice, idA, 1, _params("Alpha", address(0), 0, 0));
        vm.prank(bob);
        pad.buy{value: 150 ether}(token, 150 ether, 1);
        assertFalse(pad.isGraduated(token));
        vm.prank(bob);
        pad.buy{value: 60 ether}(token, 60 ether, 1);
        assertTrue(pad.isGraduated(token));
        // la courbe (800M) est vendue : bob détient un peu plus de 800M
        assertGt(LaunchToken(token).balanceOf(bob), 800_000_000e18);
        // le marché continue après la graduation
        vm.prank(carol);
        assertGt(pad.buy{value: 10 ether}(token, 10 ether, 1), 0);
    }

    function test_liquidityIsLocked_noAdminPath() public {
        address token = _launch(alice, idA, 1, _params("Alpha", address(0), 0, 5 ether));
        // le callback n'est appelable que par le PoolManager
        vm.prank(owner);
        vm.expectRevert(bytes("ONLY_PM"));
        pad.unlockCallback(abi.encode(uint8(0), token, owner, owner, uint256(0), uint256(0)));
        // l'owner ne peut pas envoyer de natif au contrat ni rien en sortir
        vm.prank(owner);
        (bool ok,) = address(pad).call{value: 0}("");
        assertFalse(ok);
        // seul réglage : les monnaies de paire
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        pad.setQuote(address(1), true, GRAD_TICK);
    }

    // ---------------------------------------------------------------- frais

    function test_fees_standard_allToRevenue_tokenSideBurned() public {
        address token = _launch(alice, idA, 1, _params("Alpha", address(0), 0, 0));
        LaunchToken t = LaunchToken(token);
        vm.startPrank(bob);
        uint256 got = pad.buy{value: 10 ether}(token, 10 ether, 1);
        t.approve(address(pad), got);
        pad.sell(token, got / 2, 1);
        vm.stopPrank();

        (uint256 quoteFees, uint256 burned) = pad.collectFees(token);
        assertApproxEqRel(quoteFees, 0.1 ether, 0.01e18); // 1 % de 10
        assertApproxEqRel(burned, got / 200, 0.01e18); // 1 % de la vente
        assertEq(t.balanceOf(DEAD), burned);
        assertEq(address(revenue).balance, quoteFees);
        assertEq(address(pad).balance, 0);
        // rien à récolter une seconde fois
        (quoteFees, burned) = pad.collectFees(token);
        assertEq(quoteFees + burned, 0);
    }

    function test_fees_rewards_halfToVaultHolders_paidOnlyToVault() public {
        QuantumVault va = _createVault(alice, "a");
        QuantumVault vb = _createVault(bob, "b");
        address token = _launch(alice, idA, 1, _params("Alpha", address(0), 2, 0));
        LaunchToken t = LaunchToken(token);
        assertTrue(t.rewardsEnabled());

        // alice met 3 parts dans son vault, bob 1 part ; carol garde ses tokens hors vault
        vm.prank(alice);
        uint256 a = pad.buy{value: 4 ether}(token, 4 ether, 1);
        vm.prank(alice);
        t.transfer(address(va), a);
        vm.prank(bob);
        uint256 b = pad.buy{value: 4 ether}(token, 4 ether, 1);
        vm.prank(bob);
        t.transfer(address(vb), b);
        vm.prank(carol);
        pad.buy{value: 92 ether}(token, 92 ether, 1);
        assertEq(t.vaultSupply(), a + b);

        (uint256 quoteFees,) = pad.collectFees(token);
        assertApproxEqRel(quoteFees, 1 ether, 0.01e18);
        uint256 half = quoteFees / 2;
        assertEq(address(revenue).balance, quoteFees - half);
        assertEq(address(token).balance, half);
        assertApproxEqAbs(t.claimable(address(va)) + t.claimable(address(vb)), half, 2);
        assertApproxEqRel(t.claimable(address(va)), (half * a) / (a + b), 1e12);
        assertEq(t.claimable(carol), 0);

        // n'importe qui déclenche le paiement, l'argent ne va qu'au vault
        uint256 owed = t.claimable(address(va));
        vm.prank(carol);
        assertEq(t.claim(address(va)), owed);
        assertEq(address(va).balance, owed);
        assertEq(t.claimable(address(va)), 0);
        assertEq(t.claim(carol), 0);
    }

    function test_rewards_trackVaultBalanceChanges_andLateVault() public {
        QuantumVault va = _createVault(alice, "a");
        address token = _launch(alice, idA, 1, _params("Alpha", address(0), 2, 0));
        LaunchToken t = LaunchToken(token);
        // bob reçoit des tokens à l'adresse de son futur vault, avant de le créer
        address futureVault = factory.predictVault(bob);
        vm.prank(bob);
        uint256 b = pad.buy{value: 2 ether}(token, 2 ether, 1);
        vm.prank(bob);
        t.transfer(futureVault, b);
        assertEq(t.vaultSupply(), 0);

        // frais sans aucun vault détenteur : mis de côté
        pad.collectFees(token);
        uint256 parked = t.unallocated();
        assertGt(parked, 0);

        vm.prank(alice);
        uint256 a = pad.buy{value: 2 ether}(token, 2 ether, 1);
        vm.prank(alice);
        t.transfer(address(va), a);
        _createVault(bob, "b");
        t.sync(futureVault);
        assertEq(t.vaultSupply(), a + b);

        vm.prank(carol);
        pad.buy{value: 10 ether}(token, 10 ether, 1);
        pad.collectFees(token);
        assertEq(t.unallocated(), 0);
        uint256 total = t.totalRewards();
        assertApproxEqAbs(t.claimable(address(va)) + t.claimable(futureVault), total, 2);

        // un retrait signé du vault d'alice sort les tokens : sa part s'arrête, ses gains restent dus
        uint256 owed = t.claimable(address(va));
        uint256 deadline = block.timestamp + 1;
        bytes32 next = PQSign.keyHash("a", 1);
        bytes memory sig = PQSign.wotsSign("a", 0, va.withdrawDigest(0, token, alice, a, deadline, next));
        va.withdraw(token, alice, a, deadline, next, sig);
        assertEq(t.vaultSupply(), b);
        assertEq(t.claimable(address(va)), owed);
    }

    function test_quantumMode_devBuyGoesToVault() public {
        PQLaunchpad.LaunchParams memory p = _params("Alpha", address(0), 1, 1 ether);
        (,, bytes memory sig) = _launchSig(alice, idA, 1, p);
        vm.prank(alice);
        vm.expectRevert(bytes("NO_VAULT"));
        pad.launch{value: 1 ether}(p, 1, sig);

        QuantumVault va = _createVault(alice, "a");
        vm.prank(alice);
        address token = pad.launch{value: 1 ether}(p, 1, sig);
        assertEq(LaunchToken(token).balanceOf(alice), 0);
        assertGt(LaunchToken(token).balanceOf(address(va)), 0);
    }

    // ---------------------------------------------------------------- lancement scellé

    function test_sealedLaunch_needsCommitmentAndDelay() public {
        PQLaunchpad.LaunchParams memory p = _params("Secret", address(0), 0, 0);
        p.sealSalt = keccak256("aes key");
        (, bytes32 payload, bytes memory sig) = _launchSig(alice, idA, 1, p);

        vm.prank(alice);
        vm.expectRevert(bytes("SEAL"));
        pad.launch(p, 1, sig); // jamais scellé

        bytes32 commitment = keccak256(abi.encode(alice, payload, p.sealSalt));
        vm.prank(alice);
        pad.seal(commitment, hex"c0ffee");
        vm.expectRevert(bytes("SEALED"));
        pad.seal(commitment, hex"");

        vm.prank(alice);
        vm.expectRevert(bytes("SEAL"));
        pad.launch(p, 1, sig); // trop tôt
        assertFalse(registry.isLeafUsed(idA.root, 1)); // l'échec n'a pas brûlé la feuille

        vm.warp(block.timestamp + 60);
        vm.prank(alice);
        address token = pad.launch(p, 1, sig);
        (,,,, uint8 flags,,,,,) = pad.launches(token);
        assertEq(flags, 4);
    }

    // ---------------------------------------------------------------- paire ERC-20

    function test_erc20Quote_launch_trade_fees() public {
        MockQuote q = new MockQuote();
        vm.prank(owner);
        pad.setQuote(address(q), true, GRAD_TICK);
        q.mint(alice, 1000 ether);
        q.mint(bob, 1000 ether);
        vm.prank(alice);
        q.approve(address(pad), type(uint256).max);
        vm.prank(bob);
        q.approve(address(pad), type(uint256).max);

        QuantumVault vb = _createVault(bob, "b");
        address token = _launch(alice, idA, 1, _params("Paired", address(q), 2, 3 ether));
        LaunchToken t = LaunchToken(token);
        assertGt(t.balanceOf(alice), 0);
        assertEq(q.balanceOf(alice), 997 ether);

        vm.startPrank(bob);
        uint256 got = pad.buy(token, 7 ether, 1);
        t.transfer(address(vb), got / 2);
        t.approve(address(pad), got / 2);
        uint256 out = pad.sell(token, got / 2, 1);
        vm.stopPrank();
        assertEq(q.balanceOf(bob), 993 ether + out);

        (uint256 quoteFees,) = pad.collectFees(token);
        assertApproxEqRel(quoteFees, 0.1 ether, 0.01e18);
        assertEq(q.balanceOf(address(revenue)), quoteFees - quoteFees / 2);
        uint256 owed = t.claimable(address(vb));
        assertApproxEqAbs(owed, quoteFees / 2, 2);
        t.claim(address(vb));
        assertEq(q.balanceOf(address(vb)), owed);
        // la part plateforme en ERC-20 part à la trésorerie
        revenue.sweepToken(address(q));
        assertEq(q.balanceOf(treasury), quoteFees - quoteFees / 2);

        // paire désactivée : plus de nouveaux lancements, les tokens existants restent tradables
        vm.prank(owner);
        pad.setQuote(address(q), false, GRAD_TICK);
        PQLaunchpad.LaunchParams memory p = _params("Late", address(q), 0, 0);
        (,, bytes memory sig) = _launchSig(alice, idA, 2, p);
        vm.prank(alice);
        vm.expectRevert(bytes("QUOTE"));
        pad.launch(p, 2, sig);
        vm.prank(bob);
        assertGt(pad.buy(token, 1 ether, 1), 0);
    }

    // ---------------------------------------------------------------- revenus

    function test_revenue_split_beforeAndAfterPlatformToken() public {
        address token = _launch(alice, idA, 1, _params("Platform", address(0), 0, 0));
        vm.prank(bob);
        pad.buy{value: 100 ether}(token, 100 ether, 1);
        pad.collectFees(token);
        uint256 amount = address(revenue).balance;

        // pas de token désigné, pool vide : tout va à la trésorerie
        revenue.distribute();
        assertEq(treasury.balance, amount);
        assertEq(revenue.buybackReserve(), 0);

        vm.prank(alice);
        pool.deposit{value: 1 ether}(PQSign.keyHash("pa", 0));
        vm.prank(owner);
        revenue.setPlatformToken(token);
        vm.prank(owner);
        vm.expectRevert(bytes("SET"));
        revenue.setPlatformToken(token);

        vm.prank(bob);
        pad.buy{value: 100 ether}(token, 100 ether, 1);
        pad.collectFees(token);
        amount = address(revenue).balance;
        uint256 tBefore = treasury.balance;
        revenue.distribute();
        assertEq(revenue.buybackReserve(), (amount * 6000) / 10_000);
        assertEq(pool.totalRewards(), (amount * 2000) / 10_000);
        assertEq(treasury.balance - tBefore, amount - (amount * 6000) / 10_000 - (amount * 2000) / 10_000);
        // la réserve n'est pas redistribuée
        revenue.distribute();
        assertEq(address(revenue).balance, revenue.buybackReserve());

        // rachat-et-burn
        uint256 reserve = revenue.buybackReserve();
        vm.prank(alice);
        vm.expectRevert(bytes("KEEPER"));
        revenue.buyback(reserve, 1);
        uint256 deadBefore = LaunchToken(token).balanceOf(0x000000000000000000000000000000000000dEaD);
        vm.prank(owner);
        revenue.buyback(reserve, 1);
        assertEq(revenue.buybackReserve(), 0);
        assertEq(
            LaunchToken(token).balanceOf(0x000000000000000000000000000000000000dEaD) - deadBefore, revenue.totalBurned()
        );
        assertGt(revenue.totalBurned(), 0);
    }

    function test_revenue_admin() public {
        vm.startPrank(owner);
        vm.expectRevert(bytes("BPS"));
        revenue.setSplit(6000, 4001);
        revenue.setSplit(5000, 0);
        revenue.setTreasury(carol);
        revenue.setKeeper(bob);
        vm.expectRevert(bytes("SET"));
        revenue.setLaunchpad(address(1));
        vm.expectRevert(bytes("TOKEN"));
        revenue.setPlatformToken(address(0xdead));
        vm.stopPrank();
        assertEq(revenue.treasury(), carol);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        revenue.setTreasury(alice);
    }

    function test_gas_launch() public {
        PQLaunchpad.LaunchParams memory p = _params("Gas", address(0), 0, 1 ether);
        (,, bytes memory sig) = _launchSig(alice, idA, 1, p);
        vm.prank(alice);
        uint256 g = gasleft();
        pad.launch{value: 1 ether}(p, 1, sig);
        emit log_named_uint("launch + dev buy gas", g - gasleft());
    }
}
