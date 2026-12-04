// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "v4-core/interfaces/callback/IUnlockCallback.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "v4-core/types/PoolId.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "v4-core/types/BalanceDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "v4-core/types/PoolOperation.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";
import {FullMath} from "v4-core/libraries/FullMath.sol";
import {StateLibrary} from "v4-core/libraries/StateLibrary.sol";
import {LaunchToken, IVaultFactory} from "./LaunchToken.sol";
import {PQIdentityRegistry} from "./PQIdentityRegistry.sol";

/// @title PQLaunchpad
/// @notice Launchpad où chaque token est signé par une clé à usage unique (WOTS+) de l'identité
///         post-quantique de son créateur. La signature est vérifiée on-chain et la feuille brûlée
///         dans la même transaction : la provenance d'un token ne dépend d'aucune courbe elliptique.
///
/// @dev Marché : pas de courbe maison. Chaque token naît dans un pool Uniswap v4 token/monnaie
///      (frais 1 %, sans hook) avec deux positions de liquidité 100 % en tokens, détenues par ce
///      contrat et jamais retirées :
///        - « courbe »  : 800M tokens entre le prix de lancement Pa et le prix de graduation Pb = 16·Pa,
///        - « au-delà » : 200M tokens de Pb à l'infini.
///      Une position concentrée mono-token se comporte comme une bonding curve à réserves
///      virtuelles ; comme c'est un pool v4 standard, les terminaux et les bots le tradent sans
///      intégration, dès le premier bloc. « Gradué » veut dire : prix >= Pb.
///
///      Frais : les frais de LP (1 %) reviennent à ce contrat. Côté token ils sont brûlés ; côté
///      monnaie ils vont au contrat de revenus, sauf en mode « rewards » où la moitié est versée
///      aux quantum vaults qui détiennent le token.
///
///      Administration : l'owner ne peut qu'ajouter ou désactiver des monnaies de paire. Il ne
///      touche ni aux pools, ni à la liquidité, ni aux tokens.
contract PQLaunchpad is IUnlockCallback, Ownable2Step {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;
    using BalanceDeltaLibrary for BalanceDelta;
    using SafeERC20 for IERC20;

    struct LaunchParams {
        string name;
        string symbol;
        string uri; // métadonnées (ipfs://…)
        address quote; // monnaie de la paire, address(0) = natif
        uint8 flags; // FLAG_QUANTUM | FLAG_REWARDS
        uint24 fee; // frais du pool, en centièmes de bip (10_000 = 1 %), entre MIN_FEE et MAX_FEE
        uint256 devBuy; // montant de monnaie acheté par le créateur dans la transaction (0 = aucun)
        uint256 minTokensOut;
        bytes32 sealSalt; // lancement scellé : sel de l'engagement, sinon 0
        // Aléa choisi par le créateur. Il rend l'adresse du token imprévisible avant la transaction :
        // sans lui, n'importe qui pourrait initialiser d'avance le pool d'une adresse prévisible
        // (à un prix arbitraire) et bloquer le lancement.
        bytes32 salt;
    }

    struct Launch {
        address creator;
        address quote;
        int24 gradTick;
        bool tokenIs0;
        uint8 flags;
        uint8 leaf;
        uint128 curveLiquidity;
        uint128 upperLiquidity;
        bytes32 root;
        uint24 fee;
    }

    struct Quote {
        bool enabled;
        int24 gradTick; // tick de Pb, prix exprimé en monnaie par token
    }

    enum Action {
        Create,
        Buy,
        Sell,
        Collect
    }

    uint8 public constant FLAG_QUANTUM = 1; // l'achat du créateur va dans son quantum vault
    uint8 public constant FLAG_REWARDS = 2; // 50 % des frais aux quantum vaults qui détiennent le token
    uint8 public constant FLAG_SEALED = 4; // lancement annoncé scellé (posé par le contrat)

    bytes32 public constant LAUNCH_TYPEHASH = keccak256(
        "PQLaunch(address token,bytes32 nameHash,bytes32 symbolHash,bytes32 uriHash,address quote,uint8 flags,uint24 fee)"
    );
    uint256 public constant TOTAL_SUPPLY = 1_000_000_000e18;
    uint256 public constant CURVE_SUPPLY = 800_000_000e18;
    uint256 public constant UPPER_SUPPLY = 200_000_000e18;
    // Les frais du pool sont choisis par le créateur au lancement, signés avec le reste, puis fixes.
    uint24 public constant MIN_FEE = 1_000; // 0,1 %
    uint24 public constant MAX_FEE = 100_000; // 10 %
    int24 public constant TICK_SPACING = 1;
    int24 public constant CURVE_WIDTH = 27_727; // 1.0001^27727 = 16
    uint256 public constant REWARDS_BPS = 5_000;
    uint256 public constant SEAL_DELAY = 60;
    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;

    IPoolManager public immutable poolManager;
    PQIdentityRegistry public immutable registry;
    IVaultFactory public immutable vaultFactory;
    address public immutable revenue;
    address public immutable tokenImpl;

    mapping(address => Quote) public quotes;
    mapping(address => Launch) public launches;
    address[] public allTokens;
    /// @notice Engagement d'un lancement scellé => horodatage du scellé.
    mapping(bytes32 => uint256) public sealedAt;

    uint256 private locked = 1;

    event QuoteSet(address indexed quote, bool enabled, int24 gradTick);
    event Sealed(address indexed creator, bytes32 indexed commitment, bytes ciphertext);
    event TokenCreated(
        address indexed token,
        address indexed creator,
        address indexed quote,
        PoolId poolId,
        string name,
        string symbol,
        string uri,
        uint8 flags,
        bytes32 root,
        uint256 leaf,
        uint24 fee
    );
    event Trade(
        address indexed token, address indexed trader, bool isBuy, uint256 quoteAmount, uint256 tokenAmount
    );
    event FeesCollected(address indexed token, uint256 quoteFees, uint256 tokensBurned, uint256 toHolders);

    modifier nonReentrant() {
        require(locked == 1, "REENTRANCY");
        locked = 2;
        _;
        locked = 1;
    }

    constructor(
        address owner_,
        address poolManager_,
        address registry_,
        address vaultFactory_,
        address revenue_,
        int24 nativeGradTick
    ) Ownable(owner_) {
        require(poolManager_ != address(0) && revenue_ != address(0), "ZERO");
        poolManager = IPoolManager(poolManager_);
        registry = PQIdentityRegistry(registry_);
        vaultFactory = IVaultFactory(vaultFactory_);
        revenue = revenue_;
        tokenImpl = address(new LaunchToken());
        _setQuote(address(0), true, nativeGradTick);
    }

    receive() external payable {
        require(msg.sender == address(poolManager), "NO_DIRECT");
    }

    // ------------------------------------------------------------------ monnaies de paire

    /// @notice Ajoute, modifie ou désactive une monnaie de paire. N'affecte pas les tokens existants.
    /// @param gradTick floor(log_1.0001(levée / 200M)) avec la levée en unités brutes de la monnaie,
    ///        ex. -138163 pour 200 HYPE.
    function setQuote(address quote, bool enabled, int24 gradTick) external onlyOwner {
        _setQuote(quote, enabled, gradTick);
    }

    function _setQuote(address quote, bool enabled, int24 gradTick) private {
        require(gradTick - CURVE_WIDTH > TickMath.MIN_TICK && -gradTick + CURVE_WIDTH < TickMath.MAX_TICK, "TICK");
        quotes[quote] = Quote(enabled, gradTick);
        emit QuoteSet(quote, enabled, gradTick);
    }

    // ------------------------------------------------------------------ lancement scellé

    /// @notice Annonce un lancement sans rien en révéler : seul l'engagement est publié, avec un
    ///         texte chiffré (AES-256-GCM, côté navigateur) que la clé révélera au lancement.
    ///         commitment = keccak256(abi.encode(créateur, payload du lancement, sel)).
    function seal(bytes32 commitment, bytes calldata ciphertext) external {
        require(sealedAt[commitment] == 0, "SEALED");
        sealedAt[commitment] = block.timestamp;
        emit Sealed(msg.sender, commitment, ciphertext);
    }

    // ------------------------------------------------------------------ création

    /// @notice Adresse qu'aura le token lancé par `creator` avec la feuille `leaf` de l'arbre `root`
    ///         et l'aléa `salt`. L'adresse du token est donc elle-même un engagement sur l'identité.
    function predictToken(address creator, bytes32 root, uint256 leaf, bytes32 salt) public view returns (address) {
        return Clones.predictDeterministicAddress(tokenImpl, keccak256(abi.encode(creator, root, leaf, salt)));
    }

    /// @notice Ce que la feuille doit signer (voir PQIdentityRegistry.messageDigest).
    function launchPayload(address token, LaunchParams calldata p) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                LAUNCH_TYPEHASH,
                token,
                keccak256(bytes(p.name)),
                keccak256(bytes(p.symbol)),
                keccak256(bytes(p.uri)),
                p.quote,
                p.flags,
                p.fee
            )
        );
    }

    /// @param leaf feuille (clé à usage unique) qui signe ce lancement
    /// @param sig  signature XMSS (2400 octets) du lancement
    function launch(LaunchParams calldata p, uint256 leaf, bytes calldata sig)
        external
        payable
        nonReentrant
        returns (address token)
    {
        require(
            bytes(p.name).length != 0 && bytes(p.name).length <= 64 && bytes(p.symbol).length != 0
                && bytes(p.symbol).length <= 16 && bytes(p.uri).length <= 256,
            "META"
        );
        require(p.flags <= (FLAG_QUANTUM | FLAG_REWARDS), "FLAGS");
        require(p.fee >= MIN_FEE && p.fee <= MAX_FEE, "FEE");
        Quote memory q = quotes[p.quote];
        require(q.enabled, "QUOTE");
        require(msg.value == (p.quote == address(0) ? p.devBuy : 0), "VALUE");

        // --- attestation : la feuille signe l'adresse du token et ses champs, puis est brûlée
        (, bytes32 root,,) = registry.identityOf(msg.sender);
        bytes32 salt = keccak256(abi.encode(msg.sender, root, leaf, p.salt));
        token = Clones.predictDeterministicAddress(tokenImpl, salt);
        bytes32 payload = launchPayload(token, p);
        registry.consume(msg.sender, payload, leaf, sig);

        uint8 flags = p.flags;
        if (p.sealSalt != bytes32(0)) {
            uint256 t = sealedAt[keccak256(abi.encode(msg.sender, payload, p.sealSalt))];
            require(t != 0 && block.timestamp >= t + SEAL_DELAY, "SEAL");
            flags |= FLAG_SEALED;
        }

        address recipient = msg.sender;
        if (flags & FLAG_QUANTUM != 0) {
            recipient = vaultFactory.vaultOf(msg.sender);
            require(recipient != address(0), "NO_VAULT");
        }

        // --- token + pool
        Clones.cloneDeterministic(tokenImpl, salt);
        LaunchToken(token).initialize(
            p.name, p.symbol, TOTAL_SUPPLY, flags & FLAG_REWARDS != 0, address(vaultFactory), p.quote
        );
        bool tokenIs0 = token < p.quote;
        Launch storage l = launches[token];
        l.creator = msg.sender;
        l.quote = p.quote;
        l.gradTick = q.gradTick;
        l.tokenIs0 = tokenIs0;
        l.flags = flags;
        l.leaf = uint8(leaf);
        l.root = root;
        l.fee = p.fee;
        PoolKey memory key = _key(token, p.quote, tokenIs0, p.fee);
        int24 startTick = q.gradTick - CURVE_WIDTH;
        // prix initial = Pa (monnaie par token) ; si le token est currency1, le prix du pool est inversé
        poolManager.initialize(key, TickMath.getSqrtPriceAtTick(tokenIs0 ? startTick : -startTick));
        (int24 cLo, int24 cHi, int24 uLo, int24 uHi) = _ranges(tokenIs0, q.gradTick);
        l.curveLiquidity = _liquidityForToken(tokenIs0, cLo, cHi, CURVE_SUPPLY);
        l.upperLiquidity = _liquidityForToken(tokenIs0, uLo, uHi, UPPER_SUPPLY);
        allTokens.push(token);
        poolManager.unlock(abi.encode(Action.Create, token, address(0), address(0), uint256(0), uint256(0)));

        emit TokenCreated(token, msg.sender, p.quote, key.toId(), p.name, p.symbol, p.uri, flags, root, leaf, p.fee);
        if (p.devBuy != 0) _swap(Action.Buy, token, recipient, p.devBuy, p.minTokensOut);
    }

    // ------------------------------------------------------------------ trading (le pool est aussi tradable en direct)

    /// @notice Achète avec `amountIn` de monnaie (natif : msg.value == amountIn).
    function buy(address token, uint256 amountIn, uint256 minTokensOut)
        external
        payable
        nonReentrant
        returns (uint256)
    {
        require(amountIn != 0, "ZERO");
        require(msg.value == (launches[token].quote == address(0) ? amountIn : 0), "VALUE");
        return _swap(Action.Buy, token, msg.sender, amountIn, minTokensOut);
    }

    function sell(address token, uint256 tokenAmount, uint256 minQuoteOut) external nonReentrant returns (uint256) {
        require(tokenAmount != 0, "ZERO");
        return _swap(Action.Sell, token, msg.sender, tokenAmount, minQuoteOut);
    }

    function _swap(Action a, address token, address recipient, uint256 amountIn, uint256 minOut)
        internal
        returns (uint256 out)
    {
        Launch storage l = launches[token];
        require(l.creator != address(0), "UNKNOWN");
        (uint256 spent, uint256 got) = abi.decode(
            poolManager.unlock(abi.encode(a, token, msg.sender, recipient, amountIn, minOut)), (uint256, uint256)
        );
        out = got;
        if (a == Action.Buy) {
            emit Trade(token, msg.sender, true, spent, got);
            // fin de liquidité : le surplus natif est remboursé (un ERC-20 n'est prélevé qu'à hauteur de `spent`)
            if (l.quote == address(0) && amountIn > spent) _send(msg.sender, amountIn - spent);
        } else {
            emit Trade(token, msg.sender, false, got, spent);
        }
    }

    // ------------------------------------------------------------------ frais

    /// @notice Récolte les frais de LP du pool de `token` et les répartit. Appelable par n'importe qui.
    function collectFees(address token) external nonReentrant returns (uint256 quoteFees, uint256 tokensBurned) {
        Launch memory l = launches[token];
        require(l.creator != address(0), "UNKNOWN");
        (quoteFees, tokensBurned) = abi.decode(
            poolManager.unlock(abi.encode(Action.Collect, token, address(0), address(0), uint256(0), uint256(0))),
            (uint256, uint256)
        );
        uint256 toHolders = l.flags & FLAG_REWARDS != 0 ? (quoteFees * REWARDS_BPS) / 10_000 : 0;
        if (l.quote == address(0)) {
            if (toHolders != 0) LaunchToken(token).notifyRewards{value: toHolders}(toHolders);
            _send(revenue, quoteFees - toHolders);
        } else {
            if (toHolders != 0) {
                IERC20(l.quote).safeTransfer(token, toHolders);
                LaunchToken(token).notifyRewards(toHolders);
            }
            if (quoteFees != toHolders) IERC20(l.quote).safeTransfer(revenue, quoteFees - toHolders);
        }
        emit FeesCollected(token, quoteFees, tokensBurned, toHolders);
    }

    // ------------------------------------------------------------------ callback PoolManager

    function unlockCallback(bytes calldata raw) external returns (bytes memory) {
        require(msg.sender == address(poolManager), "ONLY_PM");
        (Action a, address token, address payer, address recipient, uint256 amount, uint256 minOut) =
            abi.decode(raw, (Action, address, address, address, uint256, uint256));
        if (a == Action.Create) return _cbCreate(token);
        if (a == Action.Collect) return _cbCollect(token);
        return _cbSwap(a == Action.Buy, token, payer, recipient, amount, minOut);
    }

    function _cbCreate(address token) internal returns (bytes memory) {
        Launch memory l = launches[token];
        PoolKey memory key = _key(token, l.quote, l.tokenIs0, l.fee);
        (int24 cLo, int24 cHi, int24 uLo, int24 uHi) = _ranges(l.tokenIs0, l.gradTick);
        (BalanceDelta d1,) = poolManager.modifyLiquidity(
            key, ModifyLiquidityParams(cLo, cHi, int256(uint256(l.curveLiquidity)), 0), ""
        );
        (BalanceDelta d2,) = poolManager.modifyLiquidity(
            key, ModifyLiquidityParams(uLo, uHi, int256(uint256(l.upperLiquidity)), 0), ""
        );
        BalanceDelta d = d1 + d2;
        uint256 owed = uint256(uint128(-(l.tokenIs0 ? d.amount0() : d.amount1())));
        poolManager.sync(Currency.wrap(token));
        require(LaunchToken(token).transfer(address(poolManager), owed), "TRANSFER");
        poolManager.settle();
        return "";
    }

    function _cbSwap(bool isBuy, address token, address payer, address recipient, uint256 amount, uint256 minOut)
        internal
        returns (bytes memory)
    {
        Launch memory l = launches[token];
        // acheter le token = vendre la monnaie ; zeroForOne si l'entrée est currency0
        bool zeroForOne = isBuy ? !l.tokenIs0 : l.tokenIs0;
        BalanceDelta d = poolManager.swap(
            _key(token, l.quote, l.tokenIs0, l.fee),
            SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -int256(amount),
                sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            ""
        );
        (int128 in_, int128 out_) = zeroForOne ? (d.amount0(), d.amount1()) : (d.amount1(), d.amount0());
        uint256 spent = uint256(uint128(-in_));
        uint256 got = uint256(uint128(out_));
        require(got >= minOut && got != 0, "SLIPPAGE");
        if (isBuy) {
            if (l.quote == address(0)) {
                poolManager.sync(Currency.wrap(address(0)));
                poolManager.settle{value: spent}();
            } else {
                poolManager.sync(Currency.wrap(l.quote));
                IERC20(l.quote).safeTransferFrom(payer, address(poolManager), spent);
                poolManager.settle();
            }
            poolManager.take(Currency.wrap(token), recipient, got);
        } else {
            poolManager.sync(Currency.wrap(token));
            require(LaunchToken(token).transferFrom(payer, address(poolManager), spent), "TRANSFER");
            poolManager.settle();
            poolManager.take(Currency.wrap(l.quote), recipient, got);
        }
        return abi.encode(spent, got);
    }

    function _cbCollect(address token) internal returns (bytes memory) {
        Launch memory l = launches[token];
        PoolKey memory key = _key(token, l.quote, l.tokenIs0, l.fee);
        (int24 cLo, int24 cHi, int24 uLo, int24 uHi) = _ranges(l.tokenIs0, l.gradTick);
        (, BalanceDelta f1) = poolManager.modifyLiquidity(key, ModifyLiquidityParams(cLo, cHi, 0, 0), "");
        (, BalanceDelta f2) = poolManager.modifyLiquidity(key, ModifyLiquidityParams(uLo, uHi, 0, 0), "");
        BalanceDelta f = f1 + f2;
        (int128 t, int128 q) = l.tokenIs0 ? (f.amount0(), f.amount1()) : (f.amount1(), f.amount0());
        uint256 quoteFees = uint256(uint128(q));
        uint256 tokenFees = uint256(uint128(t));
        if (quoteFees != 0) poolManager.take(Currency.wrap(l.quote), address(this), quoteFees);
        if (tokenFees != 0) poolManager.take(Currency.wrap(token), DEAD, tokenFees);
        return abi.encode(quoteFees, tokenFees);
    }

    // ------------------------------------------------------------------ vues

    function tokenCount() external view returns (uint256) {
        return allTokens.length;
    }

    function poolKey(address token) public view returns (PoolKey memory) {
        Launch memory l = launches[token];
        return _key(token, l.quote, l.tokenIs0, l.fee);
    }

    /// @notice Tick courant exprimé en monnaie par token (comparable à `gradTick`).
    function currentTick(address token) public view returns (int24 tick) {
        Launch memory l = launches[token];
        require(l.creator != address(0), "UNKNOWN");
        (, tick,,) = poolManager.getSlot0(_key(token, l.quote, l.tokenIs0, l.fee).toId());
        if (!l.tokenIs0) tick = -tick;
    }

    /// @notice Gradué = prix >= Pb (la courbe est entièrement vendue).
    function isGraduated(address token) external view returns (bool) {
        return currentTick(token) >= launches[token].gradTick;
    }

    // ------------------------------------------------------------------ interne

    function _key(address token, address quote, bool tokenIs0, uint24 fee) internal pure returns (PoolKey memory) {
        (address c0, address c1) = tokenIs0 ? (token, quote) : (quote, token);
        return PoolKey(Currency.wrap(c0), Currency.wrap(c1), fee, TICK_SPACING, IHooks(address(0)));
    }

    // Ranges des deux positions dans l'orientation du pool
    function _ranges(bool tokenIs0, int24 gradTick)
        internal
        pure
        returns (int24 cLo, int24 cHi, int24 uLo, int24 uHi)
    {
        int24 startTick = gradTick - CURVE_WIDTH;
        if (tokenIs0) return (startTick, gradTick, gradTick, TickMath.MAX_TICK);
        return (-gradTick, -startTick, TickMath.MIN_TICK, -gradTick);
    }

    // Liquidité d'une position 100 % token. token0 : au-dessus du prix ; token1 : en dessous.
    function _liquidityForToken(bool tokenIs0, int24 lo, int24 hi, uint256 amount) internal pure returns (uint128) {
        uint160 a = TickMath.getSqrtPriceAtTick(lo);
        uint160 b = TickMath.getSqrtPriceAtTick(hi);
        uint256 liq = tokenIs0
            ? FullMath.mulDiv(amount, FullMath.mulDiv(a, b, 1 << 96), b - a)
            : FullMath.mulDiv(amount, 1 << 96, b - a);
        require(liq <= type(uint128).max, "LIQ");
        return uint128(liq);
    }

    function _send(address to, uint256 amount) internal {
        if (amount == 0) return;
        (bool ok,) = to.call{value: amount}("");
        require(ok, "SEND");
    }
}
