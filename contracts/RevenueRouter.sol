// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface ILaunchpadBuy {
    function buy(address token, uint256 amountIn, uint256 minTokensOut) external payable returns (uint256);
    function launches(address token)
        external
        view
        returns (address creator, address quote, int24, bool, uint8, uint8, uint128, uint128, bytes32);
}

interface IPoolRewards {
    function notifyReward() external payable;
    function totalDeposits() external view returns (uint256);
}

/// @title RevenueRouter
/// @notice Reçoit les revenus de la plateforme (frais des pools, en natif) et les répartit :
///         rachat-et-burn du token de la plateforme, pool des déposants, trésorerie.
/// @dev Ce contrat ne détient que les revenus de la plateforme : jamais les fonds d'un utilisateur,
///      d'un vault ou d'un pool de liquidité. L'owner règle la répartition et la trésorerie.
///      Tant que le token de la plateforme n'est pas désigné, la part « rachat » va à la
///      trésorerie ; tant que le pool est vide ou absent, sa part aussi.
contract RevenueRouter is Ownable2Step {
    using SafeERC20 for IERC20;

    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;

    address public treasury;
    uint16 public buybackBps;
    uint16 public poolBps;
    address public keeper;
    ILaunchpadBuy public launchpad; // désigné une fois
    address public platformToken; // désigné une fois
    IPoolRewards public pool;

    /// @notice Natif mis de côté pour les rachats.
    uint256 public buybackReserve;
    uint256 public totalDistributed;
    uint256 public totalBuybackSpent;
    uint256 public totalBurned;
    uint256 public totalToPool;
    uint256 public totalToTreasury;

    event Distributed(uint256 toBuyback, uint256 toPool, uint256 toTreasury);
    event Buyback(uint256 spent, uint256 burned);
    event SplitSet(uint16 buybackBps, uint16 poolBps);
    event TreasurySet(address treasury);
    event KeeperSet(address keeper);
    event PoolSet(address pool);
    event LaunchpadSet(address launchpad);
    event PlatformTokenSet(address token);

    constructor(address owner_, address treasury_, uint16 buybackBps_, uint16 poolBps_) Ownable(owner_) {
        require(treasury_ != address(0), "TREASURY");
        require(uint256(buybackBps_) + poolBps_ <= 10_000, "BPS");
        treasury = treasury_;
        buybackBps = buybackBps_;
        poolBps = poolBps_;
    }

    receive() external payable {}

    /// @notice Répartit le natif reçu depuis la dernière fois. Appelable par n'importe qui.
    function distribute() external {
        uint256 amount = address(this).balance - buybackReserve;
        if (amount == 0) return;
        uint256 toBuyback = platformToken != address(0) ? (amount * buybackBps) / 10_000 : 0;
        uint256 toPool = address(pool) != address(0) && pool.totalDeposits() != 0 ? (amount * poolBps) / 10_000 : 0;
        uint256 toTreasury = amount - toBuyback - toPool;
        buybackReserve += toBuyback;
        totalDistributed += amount;
        totalToPool += toPool;
        totalToTreasury += toTreasury;
        emit Distributed(toBuyback, toPool, toTreasury);
        if (toPool != 0) pool.notifyReward{value: toPool}();
        if (toTreasury != 0) {
            (bool ok,) = treasury.call{value: toTreasury}("");
            require(ok, "TREASURY_SEND");
        }
    }

    /// @notice Rachète le token de la plateforme avec la réserve et brûle ce qui est acheté.
    /// @param minTokensOut plancher fixé par l'appelant (protection contre un prix manipulé)
    function buyback(uint256 amount, uint256 minTokensOut) external {
        require(msg.sender == owner() || msg.sender == keeper, "KEEPER");
        require(amount != 0 && amount <= buybackReserve, "AMOUNT");
        uint256 balBefore = address(this).balance;
        uint256 out = launchpad.buy{value: amount}(platformToken, amount, minTokensOut);
        uint256 spent = balBefore - address(this).balance; // un surplus éventuel est remboursé par le launchpad
        buybackReserve -= spent;
        totalBuybackSpent += spent;
        totalBurned += out;
        IERC20(platformToken).safeTransfer(DEAD, out);
        emit Buyback(spent, out);
    }

    /// @notice Les frais perçus dans une autre monnaie que le natif vont à la trésorerie.
    function sweepToken(address token) external {
        IERC20(token).safeTransfer(treasury, IERC20(token).balanceOf(address(this)));
    }

    // ------------------------------------------------------------------ réglages

    function setSplit(uint16 buybackBps_, uint16 poolBps_) external onlyOwner {
        require(uint256(buybackBps_) + poolBps_ <= 10_000, "BPS");
        buybackBps = buybackBps_;
        poolBps = poolBps_;
        emit SplitSet(buybackBps_, poolBps_);
    }

    function setTreasury(address treasury_) external onlyOwner {
        require(treasury_ != address(0), "TREASURY");
        treasury = treasury_;
        emit TreasurySet(treasury_);
    }

    function setKeeper(address keeper_) external onlyOwner {
        keeper = keeper_;
        emit KeeperSet(keeper_);
    }

    function setPool(address pool_) external onlyOwner {
        pool = IPoolRewards(pool_);
        emit PoolSet(pool_);
    }

    /// @notice Désigne le launchpad (une seule fois : il est déployé après ce contrat).
    function setLaunchpad(address launchpad_) external onlyOwner {
        require(address(launchpad) == address(0) && launchpad_ != address(0), "SET");
        launchpad = ILaunchpadBuy(launchpad_);
        emit LaunchpadSet(launchpad_);
    }

    /// @notice Désigne le token de la plateforme (une seule fois). Il doit avoir été lancé sur le
    ///         launchpad, en paire avec le natif.
    function setPlatformToken(address token) external onlyOwner {
        require(platformToken == address(0) && address(launchpad) != address(0), "SET");
        (address creator, address quote,,,,,,,) = launchpad.launches(token);
        require(creator != address(0) && quote == address(0), "TOKEN");
        platformToken = token;
        emit PlatformTokenSet(token);
    }
}
