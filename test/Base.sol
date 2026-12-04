// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {PoolManager} from "v4-core/PoolManager.sol";
import {PQIdentityRegistry} from "../contracts/PQIdentityRegistry.sol";
import {QuantumVaultFactory} from "../contracts/QuantumVaultFactory.sol";
import {QuantumVault} from "../contracts/QuantumVault.sol";
import {QuantumPool} from "../contracts/QuantumPool.sol";
import {RevenueRouter} from "../contracts/RevenueRouter.sol";
import {PQLaunchpad} from "../contracts/PQLaunchpad.sol";
import {LaunchToken} from "../contracts/LaunchToken.sol";
import {PQSign} from "./utils/PQSign.sol";

contract MockQuote {
    string public name = "Quote";
    string public symbol = "QUO";
    uint8 public constant decimals = 18;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 v) external {
        balanceOf[to] += v;
        totalSupply += v;
    }

    function approve(address s, uint256 v) external returns (bool) {
        allowance[msg.sender][s] = v;
        return true;
    }

    function transfer(address to, uint256 v) external returns (bool) {
        balanceOf[msg.sender] -= v;
        balanceOf[to] += v;
        return true;
    }

    function transferFrom(address from, address to, uint256 v) external returns (bool) {
        allowance[from][msg.sender] -= v;
        balanceOf[from] -= v;
        balanceOf[to] += v;
        return true;
    }
}

abstract contract Base is Test {
    int24 internal constant GRAD_TICK = -138163; // levée de 200 HYPE

    address internal owner = makeAddr("owner");
    address internal treasury = makeAddr("treasury");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");

    PoolManager internal pm;
    PQIdentityRegistry internal registry;
    QuantumVaultFactory internal factory;
    QuantumPool internal pool;
    RevenueRouter internal revenue;
    PQLaunchpad internal pad;

    PQSign.Id internal idA;
    PQSign.Id internal idB;

    function setUp() public virtual {
        // FORK_POOL_MANAGER : rejouer les tests sur un fork, contre le vrai PoolManager de la chaîne
        address real = vm.envOr("FORK_POOL_MANAGER", address(0));
        pm = real == address(0) ? new PoolManager(address(this)) : PoolManager(real);
        registry = new PQIdentityRegistry();
        factory = new QuantumVaultFactory();
        pool = new QuantumPool();
        revenue = new RevenueRouter(owner, treasury, 6000, 2000);
        pad = new PQLaunchpad(owner, address(pm), address(registry), address(factory), address(revenue), GRAD_TICK);
        vm.startPrank(owner);
        revenue.setLaunchpad(address(pad));
        revenue.setPool(address(pool));
        vm.stopPrank();

        idA = PQSign.load(0);
        idB = PQSign.load(1);
        vm.deal(alice, 10_000 ether);
        vm.deal(bob, 10_000 ether);
        vm.deal(carol, 10_000 ether);
        _register(alice, idA);
    }

    function _idSig(PQSign.Id memory id, address consumer, address account, uint256 leaf, bytes32 payload)
        internal
        view
        returns (bytes memory)
    {
        return PQSign.xmssSign(id, leaf, registry.messageDigest(consumer, account, id.root, leaf, payload));
    }

    function _register(address who, PQSign.Id memory id) internal {
        bytes32 payload = keccak256(abi.encode(registry.REGISTER_TYPEHASH(), id.pubSeed, id.root));
        bytes memory sig = _idSig(id, who, who, 0, payload);
        vm.prank(who);
        registry.register(id.pubSeed, id.root, sig);
    }

    function _params(string memory name, address quote, uint8 flags, uint256 devBuy)
        internal
        pure
        returns (PQLaunchpad.LaunchParams memory p)
    {
        p.name = name;
        p.symbol = "TKN";
        p.uri = "ipfs://meta";
        p.quote = quote;
        p.flags = flags;
        p.fee = 10_000;
        p.devBuy = devBuy;
        p.salt = keccak256(bytes(name));
    }

    function _launchSig(address who, PQSign.Id memory id, uint256 leaf, PQLaunchpad.LaunchParams memory p)
        internal
        view
        returns (address token, bytes32 payload, bytes memory sig)
    {
        token = pad.predictToken(who, id.root, leaf, p.salt);
        payload = this.payloadOf(token, p);
        sig = _idSig(id, address(pad), who, leaf, payload);
    }

    function payloadOf(address token, PQLaunchpad.LaunchParams calldata p) external view returns (bytes32) {
        return pad.launchPayload(token, p);
    }

    function _launch(address who, PQSign.Id memory id, uint256 leaf, PQLaunchpad.LaunchParams memory p)
        internal
        returns (address token)
    {
        (, , bytes memory sig) = _launchSig(who, id, leaf, p);
        vm.prank(who);
        token = pad.launch{value: p.quote == address(0) ? p.devBuy : 0}(p, leaf, sig);
    }

    function _createVault(address who, string memory family) internal returns (QuantumVault v) {
        vm.prank(who);
        v = QuantumVault(
            payable(factory.createVault(PQSign.keyHash(family, 0), PQSign.keyHash(string.concat(family, "-rec"), 0)))
        );
    }
}
