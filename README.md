# Hashward

A token launchpad for Elysium (EVM L2, chain ID 99901, gas in HYPE) where every launch is signed
with a one-time hash-based key. The signature is verified by the launchpad contract inside the
launch transaction, and the key is marked as spent in the same transaction.

Site: https://hashward.app · Docs: https://hashward.app/docs · X: https://x.com/hashward_

This code has not been audited by a third party.

## Layout

| Folder | Content |
|---|---|
| `contracts/` | the 7 contracts and the 2 verification libraries |
| `test/` | Foundry tests (vectors shared with TypeScript in `test/vectors/`) |
| `script/Deploy.s.sol` | deployment; everything comes from `.env` |
| `sdk/` | TypeScript library: signing, key derivation, typed messages, one-time-key guard |
| `web/` | the site (Next.js, wagmi, viem) and its indexer |

## Cryptography

- **WOTS+** from RFC 8391 (§3.1): n = 32, w = 16, len = 67.
- **Merkle tree** of 256 one-time keys per identity (the XMSS construction of RFC 8391, height 8).
  The public key is (seed, root); a signature is 2,400 bytes.
- Differences from the RFC, all documented in `contracts/lib/`:
  1. the hash is keccak256 (native on the EVM) instead of SHA-2 / SHAKE;
  2. a WOTS+ public key is compressed by hashing the concatenation of its chain ends instead of
     an L-tree (as SPHINCS+ does);
  3. no per-message randomness: what is signed is always a typed digest that contains the chain,
     the contract, the account, the root and the key number.
- Security rests on second-preimage resistance of keccak256.
- **A key signs once.** The registry rejects a spent key; the SDK refuses to sign a second
  message with a key it has already used (`sdk/src/store.ts`).

Verifying an identity signature costs about 157,000 gas.

## Contracts

| Contract | Role | Administration |
|---|---|---|
| `PQIdentityRegistry` | binds a wallet to the root of its key tree, verifies signatures, records spent keys, rotation | none |
| `PQLaunchpad` | launches a signed token, opens its Uniswap v4 pool, buys and sells, fee collection | the owner adds or disables quote currencies and sets the curve range for future launches |
| `LaunchToken` | fixed-supply ERC-20 (1 billion), no tax, no mint | none |
| `QuantumVault` | personal vault: native and ERC-20 only leave with a WOTS+ signature | none |
| `QuantumVaultFactory` | one vault per wallet, deterministic address | none |
| `QuantumPool` | HYPE deposits that only leave with a WOTS+ signature and share part of the revenue | none |
| `RevenueRouter` | splits platform revenue: buyback-and-burn, pool, treasury | the owner sets the split, treasury, keeper and links |

No contract is upgradeable and none has a pause. The owner cannot reach vaults, deposits, tokens
or liquidity.

### Deployment on Elysium (verified source)

| Contract | Address |
|---|---|
| PQLaunchpad | `0x62fCdF9CEbf80f318927d646fe1Ed986244a1746` |
| PQIdentityRegistry | `0x9EBdB96378eb018343Ad1A5f3DEd7F0902765A41` |
| QuantumVaultFactory | `0x1E1CCF91b7c4BFE58FdF63e67ef7A661463b090A` |
| QuantumPool | `0x596E1283981D7eFbEead28d44b5ADaa457F6206a` |
| RevenueRouter | `0xd399E2df9A24946e220b67BEfA2A15EEfE10B3C0` |
| Uniswap v4 PoolManager (not ours) | `0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1` |

Explorer: https://elysium.kinetiq.xyz/explorer

### Market

No custom curve. Each token is born in a Uniswap v4 pool against native HYPE, with no hook. The
pool fee is chosen by the creator at launch (0.1% to 10%), signed with the rest, then fixed.
Liquidity is two token-only positions held by the launchpad, which has no function to remove
them: 800 million from the starting price to 16 times that price, 200 million above.

Fees taken in the token (sells) are burned. Fees taken in HYPE (buys) go to the `RevenueRouter`.

## Build and test

```bash
# dependencies (Foundry)
forge install foundry-rs/forge-std OpenZeppelin/openzeppelin-contracts@v5.4.0 Uniswap/v4-core@v1.0.2

forge build
forge test
# launchpad tests against the real PoolManager, on a fork:
FORK_POOL_MANAGER=0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1 \
  forge test --fork-url https://rpc.elysium.kinetiq.xyz --match-contract LaunchpadTest

cd sdk && pnpm install && pnpm test
cd web && pnpm install && cp .env.example .env.local && pnpm dev
```

Compiler settings are in `foundry.toml` (solc 0.8.26, via-IR, cancun).

## License

MIT
