// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface IVaultFactory {
    function isVault(address) external view returns (bool);
    function vaultOf(address) external view returns (address);
}

interface IERC20Min {
    function transfer(address to, uint256 value) external returns (bool);
}

/// @title LaunchToken
/// @notice ERC-20 standard à supply fixe, sans taxe, sans owner, sans mint après la création.
///         Clone EIP-1167 créé par le launchpad.
/// @dev Mode « rewards » : le token suit lui-même ce que détiennent les quantum vaults, et
///      répartit entre eux, au prorata, la part des frais que le launchpad lui verse (dans la
///      monnaie de la paire). Les gains ne sont payés qu'au vault : seule une signature WOTS+
///      peut ensuite les en sortir. Hors mode rewards, aucun appel externe n'est fait au transfert.
contract LaunchToken {
    uint256 private constant PRECISION = 1e27;

    address public immutable launchpad;

    string public name;
    string public symbol;
    uint8 public constant decimals = 18;
    uint256 public totalSupply;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    // ---- rewards
    bool public rewardsEnabled;
    IVaultFactory public vaultFactory;
    /// @notice Monnaie des gains (address(0) = natif) : celle de la paire.
    address public rewardAsset;
    /// @notice Total des tokens détenus par des vaults et pris en compte.
    uint256 public vaultSupply;
    uint256 public accRewardPerToken;
    /// @notice Gains reçus alors qu'aucun vault ne détenait le token : versés au prochain apport.
    uint256 public unallocated;
    uint256 public totalRewards;
    mapping(address => uint256) public trackedBalance;
    mapping(address => uint256) private _debt;
    mapping(address => uint256) private _pending;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);
    event RewardsAdded(uint256 amount);
    event RewardsClaimed(address indexed vault, uint256 amount);

    constructor() {
        launchpad = msg.sender;
    }

    function initialize(
        string calldata name_,
        string calldata symbol_,
        uint256 supply,
        bool rewards,
        address vaultFactory_,
        address rewardAsset_
    ) external {
        require(msg.sender == launchpad && totalSupply == 0, "INIT");
        name = name_;
        symbol = symbol_;
        totalSupply = supply;
        balanceOf[msg.sender] = supply;
        rewardsEnabled = rewards;
        vaultFactory = IVaultFactory(vaultFactory_);
        rewardAsset = rewardAsset_;
        emit Transfer(address(0), msg.sender, supply);
    }

    // ------------------------------------------------------------------ ERC-20

    function approve(address spender, uint256 value) external returns (bool) {
        allowance[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }

    function transfer(address to, uint256 value) external returns (bool) {
        _transfer(msg.sender, to, value);
        return true;
    }

    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        uint256 a = allowance[from][msg.sender];
        if (a != type(uint256).max) {
            require(a >= value, "ALLOWANCE");
            allowance[from][msg.sender] = a - value;
        }
        _transfer(from, to, value);
        return true;
    }

    function _transfer(address from, address to, uint256 value) internal {
        uint256 b = balanceOf[from];
        require(b >= value, "BALANCE");
        unchecked {
            balanceOf[from] = b - value;
            balanceOf[to] += value;
        }
        emit Transfer(from, to, value);
        if (rewardsEnabled) {
            _track(from);
            if (to != from) _track(to);
        }
    }

    // ------------------------------------------------------------------ rewards

    /// @notice Apport de gains par le launchpad (natif : msg.value ; ERC-20 : déjà transféré).
    function notifyRewards(uint256 amount) external payable {
        require(msg.sender == launchpad, "LAUNCHPAD");
        if (rewardAsset == address(0)) amount = msg.value;
        totalRewards += amount;
        uint256 supply = vaultSupply;
        if (supply == 0) {
            unallocated += amount;
        } else {
            accRewardPerToken += ((amount + unallocated) * PRECISION) / supply;
            unallocated = 0;
        }
        emit RewardsAdded(amount);
    }

    /// @notice Prend en compte le solde actuel de `vault` (utile si des tokens y ont été envoyés
    ///         avant sa création). Sans effet pour une adresse qui n'est pas un vault.
    function sync(address vault) external {
        _track(vault);
    }

    /// @notice Gains de `vault` non encore payés.
    function claimable(address vault) external view returns (uint256) {
        return _pending[vault] + (trackedBalance[vault] * accRewardPerToken) / PRECISION - _debt[vault];
    }

    /// @notice Paie au vault ses gains. Appelable par n'importe qui : l'argent ne va qu'au vault.
    function claim(address vault) external returns (uint256 amount) {
        _track(vault);
        amount = _pending[vault];
        if (amount == 0) return 0;
        _pending[vault] = 0;
        emit RewardsClaimed(vault, amount);
        if (rewardAsset == address(0)) {
            (bool ok,) = vault.call{value: amount}("");
            require(ok, "SEND");
        } else {
            require(IERC20Min(rewardAsset).transfer(vault, amount), "TRANSFER");
        }
    }

    function _track(address a) private {
        uint256 old = trackedBalance[a];
        if (old == 0 && !vaultFactory.isVault(a)) return;
        uint256 acc = accRewardPerToken;
        _pending[a] += (old * acc) / PRECISION - _debt[a];
        uint256 cur = balanceOf[a];
        trackedBalance[a] = cur;
        _debt[a] = (cur * acc) / PRECISION;
        vaultSupply = vaultSupply - old + cur;
    }
}
