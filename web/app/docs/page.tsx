import type { Metadata } from "next";
import Link from "next/link";
import { cfg, explorerAddress } from "@/lib/config";

export const metadata: Metadata = {
  title: "Docs",
  description: "How a signed launch works, the signature scheme and its parameters, where the keys come from, what the contracts can and cannot do, and how to check all of it yourself.",
};

const POOL_MANAGER = "0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1";

const CONTRACTS: { name: string; address?: string; role: string; admin: string }[] = [
  { name: "PQLaunchpad", address: cfg.launchpad, role: "Launches a signed token, opens its Uniswap v4 pool, routes buys and sells, collects the pool fees.", admin: "The owner can add or disable quote currencies and set the curve range used by future launches. Nothing else." },
  { name: "PQIdentityRegistry", address: cfg.registry, role: "Binds a wallet to the root of its key tree, verifies signatures, records which keys are spent.", admin: "None. No owner." },
  { name: "QuantumVaultFactory", address: cfg.vaultFactory, role: "Creates one vault per wallet at a deterministic address.", admin: "None. No owner." },
  { name: "QuantumPool", address: cfg.pool, role: `Holds ${cfg.nativeSymbol} deposits that only leave with a hash-based signature, and receives a share of platform revenue.`, admin: "None. No owner." },
  { name: "RevenueRouter", address: cfg.revenue, role: "Receives the platform's share of fees and splits it between buyback-and-burn, the pool and the treasury.", admin: "The owner sets the split, the treasury address, the keeper, the linked pool and launchpad, and (once) the platform token. It cannot reach vaults, deposits, tokens or liquidity." },
];

const TOC: [string, string][] = [
  ["launch", "How a launch works"],
  ["scheme", "Signature scheme"],
  ["keys", "Where the keys come from"],
  ["threat", "What holds and what does not"],
  ["market", "Market and fees"],
  ["vaults", "Vaults and pool"],
  ["contracts", "Contracts"],
  ["verify", "Check it yourself"],
  ["limits", "Limits"],
];

export default function Page() {
  return (
    <main id="top">
      <section className="page-hero">
        <div className="rail">
          <span className="eyebrow">{cfg.brand} · documentation</span>
          <h1>Docs</h1>
          <p>What the contracts do, which cryptography they use, what that protects and what it does not, and how to check every claim on this site against the chain.</p>
        </div>
      </section>
      <div className="rail page-wrap">
        <nav className="ledger doc-toc" aria-label="On this page">
          {TOC.map(([id, label]) => <a key={id} href={`#${id}`}>{label}</a>)}
        </nav>

        <section className="ledger doc" id="launch">
          <h2>How a launch works</h2>
          <p>A token launched here carries a signature made with a hash-based key that is used once and never again. The launchpad contract checks that signature inside the launch transaction. If it does not match, the transaction reverts and no token exists.</p>
          <ol>
            <li><b>Identity.</b> Your browser builds a Merkle tree of 256 one-time keys and registers its root on-chain, bound to your wallet. Registering is itself signed with key 0, so the registry only accepts a root whose owner can sign with it.</li>
            <li><b>Message.</b> For a launch, the site computes the address the token will have, then the message to sign: token address, name, symbol, metadata URI, quote currency, launch mode and pool fee. That message is wrapped with the chain ID, the registry address, the launchpad address, your wallet, your root and the key number.</li>
            <li><b>Signature.</b> The browser signs with the next unused key. The signature is 2,400 bytes: the one-time signature plus the Merkle path that proves the key belongs to your registered root.</li>
            <li><b>Verification.</b> <code>launch()</code> rebuilds the same message from the transaction&apos;s own parameters, asks the registry to verify the signature, and marks the key as spent. Then it creates the token and opens the pool. All of this is one transaction.</li>
          </ol>
          <p>Because the message includes the chain, both contracts, the wallet and the key number, a signature cannot be replayed on another chain, another contract, another wallet or a second launch.</p>
        </section>

        <section className="ledger doc" id="scheme">
          <h2>Signature scheme</h2>
          <p>Nothing here is a new construction. It is WOTS+ and the XMSS tree from RFC 8391, with the hash function swapped for the one the EVM has natively.</p>
          <div className="contracts">
            <div><span>One-time signature</span><b>WOTS+ (RFC 8391 §3.1), n = 32 bytes, w = 16, 67 chains</b></div>
            <div><span>Key tree</span><b>Merkle tree of height 8: 256 one-time keys per identity</b></div>
            <div><span>Hash function</span><b>keccak256</b></div>
            <div><span>Public key</span><b>public seed (32 bytes) + tree root (32 bytes)</b></div>
            <div><span>Signature size</span><b>2,400 bytes</b></div>
            <div><span>On-chain verification cost</span><b>about 157,000 gas</b></div>
            <div><span>Security assumption</span><b>second-preimage resistance of keccak256</b></div>
          </div>
          <h3>Differences from the RFC</h3>
          <ul>
            <li>keccak256 replaces SHA-2 / SHAKE, because it is the cheap native hash on the EVM.</li>
            <li>The 67 chain ends of a one-time key are compressed by hashing their concatenation instead of an L-tree, as SPHINCS+ does.</li>
            <li>There is no per-message randomness. What is signed is always a typed digest that already contains the chain, the contract, the account, the root and the key number.</li>
          </ul>
          <p>A one-time key must sign one message only: two signatures from the same key give an attacker enough material to forge others. The registry keeps a 256-bit map of spent keys per root and rejects a spent key. The site also refuses to sign a second, different message with a key it has already used in this browser. Key 255 is reserved for rotating to a new tree.</p>
        </section>

        <section className="ledger doc" id="keys">
          <h2>Where the keys come from</h2>
          <p>The key tree is derived in your browser from a signature your wallet makes over a fixed message, optionally combined with a passphrase stretched with scrypt. The secret never leaves the browser and is not stored on any server; signing the same message with the same wallet and passphrase rebuilds the same tree on any device.</p>
          <p>The derivation assumes a wallet that signs deterministically (RFC 6979: MetaMask, Rabby, Ledger, Trezor). The site compares the derived root with the registered one and tells you when they differ.</p>
        </section>

        <section className="ledger doc" id="threat">
          <h2>What holds and what does not</h2>
          <h3>Relies only on hash-based signatures</h3>
          <ul>
            <li>The provenance of a token: which identity signed its launch. Once recorded, it can be re-verified by anyone, forever, without trusting this site.</li>
            <li>Withdrawals from a quantum vault and from the quantum pool. No path out of either contract checks an elliptic-curve signature for authorisation.</li>
          </ul>
          <h3>Still relies on today&apos;s cryptography</h3>
          <ul>
            <li>The wallet that pays gas, and every token or {cfg.nativeSymbol} held in an ordinary wallet.</li>
            <li>{cfg.chainName} itself: its sequencer, its bridge and its transaction format.</li>
            <li>Trading a token. A token launched here is a plain ERC-20; the signature attests its launch, it does not change how the token moves.</li>
          </ul>
        </section>

        <section className="ledger doc" id="market">
          <h2>Market and fees</h2>
          <p>There is no custom bonding curve. Each token is born in a Uniswap v4 pool against native {cfg.nativeSymbol}, with no hook, so any router or terminal that speaks v4 can trade it from the first block.</p>
          <ul>
            <li><b>Supply.</b> 1,000,000,000 tokens, fixed. No mint function, no transfer tax, no blacklist.</li>
            <li><b>Liquidity.</b> 800 million tokens sit on a range from the starting price to 16 times that price, and 200 million above it. Both positions belong to the launchpad contract, which has no function to remove them.</li>
            <li><b>Pool fee.</b> Chosen by the creator at launch, between 0.1% and 10%. It is part of the signed message and cannot change afterwards.</li>
            <li><b>Fees taken in the token</b> (on sells) are burned.</li>
            <li><b>Fees taken in {cfg.nativeSymbol}</b> (on buys) go to the revenue router, which splits them between buying back and burning the platform token, the quantum pool and the treasury. The live split is read from the contract on the <Link href="/launchpad/revenue">Revenue</Link> page.</li>
          </ul>
          <h3>Launch modes</h3>
          <ul>
            <li><b>Standard.</b> The creator&apos;s optional first buy goes to their wallet.</li>
            <li><b>Quantum.</b> The creator&apos;s first buy goes to their quantum vault.</li>
            <li><b>Rewards.</b> Half of the token&apos;s {cfg.nativeSymbol} fees are split between the quantum vaults holding the token at the moment the fees are collected, in proportion to their balance.</li>
            <li><b>Sealed.</b> The creator first publishes a commitment and an encrypted announcement, waits at least 60 seconds, then launches by revealing the key.</li>
          </ul>
        </section>

        <section className="ledger doc" id="vaults">
          <h2>Vaults and pool</h2>
          <p>A quantum vault is a personal contract that holds {cfg.nativeSymbol} and ERC-20 tokens. Anyone can deposit. A withdrawal needs a one-time hash-based signature over the asset, the recipient, the amount, a deadline and the hash of the next key; each withdrawal rotates the vault to that next key. A separate recovery key can replace the main one. There is no recovery by wallet signature alone and no administrator.</p>
          <p>The quantum pool works the same way for {cfg.nativeSymbol} deposits. Its share of platform revenue is split between the deposits present when the revenue is distributed, in proportion to their size.</p>
        </section>

        <section className="ledger doc" id="contracts">
          <h2>Contracts</h2>
          <p>Deployed on {cfg.chainName} (chain ID {cfg.chainId}). The source of each contract is verified on the explorer: the code you read there is the code that runs. None of them is upgradeable and none has a pause.{cfg.githubUrl ? <> The contracts, their tests, the signing library and this site are on <a href={cfg.githubUrl} target="_blank" rel="noopener noreferrer">GitHub</a>.</> : null}</p>
          <div className="doc-contracts">
            {CONTRACTS.map((c) => (
              <div key={c.name}>
                <div className="head">
                  <b>{c.name}</b>
                  {c.address ? (
                    explorerAddress(c.address)
                      ? <a href={`${explorerAddress(c.address)}?tab=contract`} target="_blank" rel="noopener noreferrer"><code>{c.address}</code> ↗</a>
                      : <code>{c.address}</code>
                  ) : <span className="faint">Not deployed</span>}
                </div>
                <p>{c.role}</p>
                <p className="faint">Admin: {c.admin}</p>
              </div>
            ))}
            <div>
              <div className="head">
                <b>Uniswap v4 PoolManager</b>
                {explorerAddress(POOL_MANAGER) && cfg.chainId === 99901
                  ? <a href={explorerAddress(POOL_MANAGER)} target="_blank" rel="noopener noreferrer"><code>{POOL_MANAGER}</code> ↗</a>
                  : <span className="faint">chain default</span>}
              </div>
              <p>Not ours. The canonical v4 singleton on {cfg.chainName}, where every pool lives.</p>
            </div>
          </div>
          <p>Each token and each vault is its own contract, created by the launchpad and the factory. Their addresses appear on the token pages and in <Link href="/analytics">Analytics</Link>.</p>
        </section>

        <section className="ledger doc" id="verify">
          <h2>Check it yourself</h2>
          <ul>
            <li><b>In the browser.</b> Every token page has a &quot;Verify in my browser&quot; button. Your machine reads the launch from the chain, rebuilds the signed message and checks the signature locally. No server takes part.</li>
            <li><b>On the explorer.</b> Open a launch transaction: the input of <code>launch()</code> contains the 2,400-byte signature and the key number, and the registry emits the event that marks the key as spent.</li>
            <li><b>From a terminal.</b> The registry exposes a read-only <code>verify(pubSeed, root, consumer, account, leaf, payload, signature)</code> that returns true or false, and the launchpad exposes <code>launchPayload(token, params)</code> to rebuild the payload. Any RPC client can call both.</li>
            <li><b>Liquidity.</b> Read the launchpad source: there is no function that decreases or removes a position.</li>
          </ul>
        </section>

        <section className="ledger doc" id="limits">
          <h2>Limits</h2>
          <ul>
            <li>An identity signs 256 times. After that it rotates to a new tree with its last key.</li>
            <li>The record of keys already used for signing lives in your browser. The contract always rejects a spent key; the remaining risk is signing two different messages with one key from two browsers before either is sent.</li>
            <li>Generating the tree takes a few seconds: about 770,000 hashes.</li>
            <li>The NIST schemes (ML-DSA, SLH-DSA, Falcon) are not used. Verifying them on-chain costs far more gas than WOTS+, and verifying them only off-chain would not give the same guarantee.</li>
            <li>The buyback can only buy a token launched on this launchpad.</li>
          </ul>
          <p className="note">Tokens launched here are created by their users and can lose all of their value. Nothing on this site is financial advice.</p>
        </section>
      </div>
    </main>
  );
}
