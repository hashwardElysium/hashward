// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {QuantumVault} from "./QuantumVault.sol";

/// @title QuantumVaultFactory
/// @notice Crée un vault par wallet (clone EIP-1167 à adresse déterministe). Sans owner.
contract QuantumVaultFactory {
    address public immutable IMPLEMENTATION;

    mapping(address => address) public vaultOf;
    mapping(address => bool) public isVault;
    uint256 public vaultCount;

    event VaultCreated(address indexed owner, address indexed vault, bytes32 pubKeyHash, bytes32 recoveryKeyHash);

    error VaultExists();

    constructor() {
        IMPLEMENTATION = address(new QuantumVault());
    }

    /// @notice Crée le vault de `msg.sender`.
    /// @param pubKeyHash engagement de la première clé WOTS+
    /// @param recoveryKeyHash engagement de la clé de secours
    function createVault(bytes32 pubKeyHash, bytes32 recoveryKeyHash) external returns (address vault) {
        if (vaultOf[msg.sender] != address(0)) revert VaultExists();
        vault = Clones.cloneDeterministic(IMPLEMENTATION, bytes32(uint256(uint160(msg.sender))));
        vaultOf[msg.sender] = vault;
        isVault[vault] = true;
        unchecked {
            ++vaultCount;
        }
        QuantumVault(payable(vault)).initialize(msg.sender, pubKeyHash, recoveryKeyHash);
        emit VaultCreated(msg.sender, vault, pubKeyHash, recoveryKeyHash);
    }

    /// @notice Adresse qu'aura (ou qu'a) le vault de `owner`.
    function predictVault(address owner) external view returns (address) {
        return Clones.predictDeterministicAddress(IMPLEMENTATION, bytes32(uint256(uint160(owner))), address(this));
    }
}
