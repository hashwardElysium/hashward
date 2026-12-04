// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {PoolManager} from "v4-core/PoolManager.sol";
import {PQIdentityRegistry} from "../contracts/PQIdentityRegistry.sol";
import {QuantumVaultFactory} from "../contracts/QuantumVaultFactory.sol";
import {QuantumPool} from "../contracts/QuantumPool.sol";
import {RevenueRouter} from "../contracts/RevenueRouter.sol";
import {PQLaunchpad} from "../contracts/PQLaunchpad.sol";

/// @notice Déploie tout le protocole. Rien n'est en dur : tout vient de l'environnement (.env).
///   DEPLOYER_PRIVATE_KEY  clé du déployeur (jamais commitée)
///   OWNER_ADDRESS         owner du launchpad (monnaies de paire) et des revenus (répartition)
///   TREASURY_ADDRESS      reçoit la part trésorerie des revenus
///   POOL_MANAGER          PoolManager Uniswap v4 de la chaîne (sur une chaîne locale 31337, s'il est
///                         absent, un PoolManager de test est déployé)
///   NATIVE_GRAD_TICK      tick de graduation des paires en natif (ex. -138163 = levée de 200 HYPE)
///   BUYBACK_BPS, POOL_BPS répartition des revenus (le reste va à la trésorerie)
contract Deploy is Script {
    function run() external {
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(pk);
        address owner = vm.envAddress("OWNER_ADDRESS");
        address treasury = vm.envAddress("TREASURY_ADDRESS");
        address poolManager = vm.envOr("POOL_MANAGER", address(0));
        int24 gradTick = int24(vm.envInt("NATIVE_GRAD_TICK"));
        uint16 buybackBps = uint16(vm.envUint("BUYBACK_BPS"));
        uint16 poolBps = uint16(vm.envUint("POOL_BPS"));
        require(owner != address(0) && treasury != address(0), "OWNER_ADDRESS / TREASURY_ADDRESS is zero");

        vm.startBroadcast(pk);
        if (poolManager == address(0)) {
            require(block.chainid == 31337, "POOL_MANAGER is required outside a local chain");
            poolManager = address(new PoolManager(deployer));
        }
        require(poolManager.code.length != 0, "POOL_MANAGER has no code");

        PQIdentityRegistry registry = new PQIdentityRegistry();
        QuantumVaultFactory factory = new QuantumVaultFactory();
        QuantumPool pool = new QuantumPool();
        // le déployeur règle les liens, puis transmet la propriété
        RevenueRouter revenue = new RevenueRouter(deployer, treasury, buybackBps, poolBps);
        PQLaunchpad pad =
            new PQLaunchpad(owner, poolManager, address(registry), address(factory), address(revenue), gradTick);
        revenue.setLaunchpad(address(pad));
        revenue.setPool(address(pool));
        if (owner != deployer) revenue.transferOwnership(owner); // l'owner doit appeler acceptOwnership()
        vm.stopBroadcast();

        string memory o = "deployment";
        vm.serializeUint(o, "chainId", block.chainid);
        vm.serializeUint(o, "block", block.number);
        vm.serializeAddress(o, "poolManager", poolManager);
        vm.serializeAddress(o, "registry", address(registry));
        vm.serializeAddress(o, "vaultFactory", address(factory));
        vm.serializeAddress(o, "pool", address(pool));
        vm.serializeAddress(o, "revenue", address(revenue));
        vm.serializeAddress(o, "owner", owner);
        vm.serializeAddress(o, "treasury", treasury);
        string memory json = vm.serializeAddress(o, "launchpad", address(pad));
        vm.writeJson(json, string.concat("deployments/", vm.toString(block.chainid), ".json"));

        console2.log("registry    ", address(registry));
        console2.log("vaultFactory", address(factory));
        console2.log("pool        ", address(pool));
        console2.log("revenue     ", address(revenue));
        console2.log("launchpad   ", address(pad));
    }
}
