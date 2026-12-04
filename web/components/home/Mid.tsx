"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { isAddress, type Address, type Hex, hexToBytes } from "viem";
import { useAccount } from "wagmi";
import { registryAbi } from "@pq/abis";
import * as D from "@pq/digests";
import { pqAddress } from "@pq/identity";
import { pickLeaf } from "@pq/store";
import { C, cfg, explorerAddress, live } from "@/lib/config";
import { feeParts, pct } from "@/lib/fees";
import { ago, fmtNum, short, utc } from "@/lib/format";
import { useAction, useMounted, useNow, useSend, useStateData, useWalletData } from "@/lib/hooks";
import { useChainIdentity, useIdentity, usedCount } from "@/lib/identity";
import { ConnectButton } from "../Chrome";
import { Avatar, Spinner, Tags } from "../ui";
import { fmtMcap } from "./Top";

export function HowItWorks() {
  const { data } = useStateData();
  const [rewards, setRewards] = useState(true);
  const rev = data?.revenue;
  const parts = useMemo(() => feeParts(rev, rewards), [rev, rewards]);
  return (
    <section className="sec tight" id="how">
      <div className="rail">
        <div className="sec-left"><div><h2>How it works</h2><p>Four steps. The first one happens in your browser, the other three on-chain.</p></div></div>
        <div className="flow">
          <div className="step"><span className="n">01</span><h3>Derive</h3><p>Your wallet signs one fixed message. Your browser turns that signature, plus an optional passphrase, into 256 one-time hash-based keys. Nothing is uploaded.</p></div>
          <div className="step"><span className="n">02</span><h3>Sign</h3><p>One of those keys signs the token: its address, name, symbol, metadata, pair, mode and pool fee. The registry contract verifies the signature and burns the key in the launch transaction.</p></div>
          <div className="step"><span className="n">03</span><h3>Trade</h3><p>The token starts in a Uniswap v4 pool from its first block: a pool fee chosen by its creator, no hook, fixed supply of 1 billion. The liquidity belongs to the launchpad contract, which has no function to withdraw it.</p></div>
          <div className="step"><span className="n">04</span><h3>Fees</h3><p>Fees taken in the token are burned. Fees taken in {cfg.nativeSymbol} go to the revenue contract; in rewards mode, half of them is paid to the quantum vaults that hold the token.</p></div>
        </div>
        <div className="feebar">
          <div className="feebar-head">
            <span className="label">Where a trade&apos;s fees go · example with a 1% pool fee</span>
            <div className="seg" role="group" aria-label="Token mode">
              <button type="button" className={rewards ? "on" : ""} onClick={() => setRewards(true)}>Rewards mode</button>
              <button type="button" className={rewards ? "" : "on"} onClick={() => setRewards(false)}>Standard</button>
            </div>
          </div>
          {live && rev ? (
            <>
              <div className="stack" role="img" aria-label={parts.map((p) => `${pct(p.v)} ${p.k}`).join(", ")}>
                {parts.filter((p) => p.v > 0).map((p) => <i key={p.k} style={{ flexGrow: p.v, flexBasis: 0, background: p.c }} />)}
              </div>
              <div className="fee-legend">
                {parts.map((p) => <span key={p.k} style={p.v ? undefined : { opacity: 0.55 }}><i style={{ background: p.c }} /><b>{pct(p.v)}</b> {p.k}</span>)}
              </div>
              <p className="note" style={{ marginTop: 0 }}>
                Read from the revenue contract: {rev.buybackBps / 100}% buyback, {rev.poolBps / 100}% pool, the rest to the treasury.
                {rev.platformToken ? "" : " No platform token is set yet, so the buyback share currently goes to the treasury."}
                {rev.poolDeposits > 0 ? "" : " The quantum pool is empty, so its share currently goes to the treasury."}
                {" "}On a sell, the fee is taken in the token and burned.
              </p>
            </>
          ) : (
            <p className="note" style={{ marginTop: 0 }}>{live ? "Reading the split from the revenue contract…" : "Not live yet. The split is read from the revenue contract once it is deployed."} On a sell, the fee is taken in the token and burned.</p>
          )}
        </div>
      </div>
    </section>
  );
}

export function LeafGrid({ built, used, next }: { built: number; used?: bigint; next?: number }) {
  return (
    <div className="leaves" role="img" aria-label={`${built} of 256 keys built`}>
      {Array.from({ length: 256 }, (_, i) => {
        const u = used !== undefined && (used >> BigInt(i)) & 1n;
        const cls = i >= built ? "" : u ? "u" : i === next ? "n" : i === 255 ? "r" : "b";
        return <i key={i} className={cls} />;
      })}
    </div>
  );
}

function IdentityPanel() {
  const mounted = useMounted();
  const { address } = useAccount();
  const pq = useIdentity();
  const chain = useChainIdentity(mounted ? address : undefined);
  const { write } = useSend();
  const act = useAction();
  const [pass, setPass] = useState("");

  if (!live) {
    return (
      <div className="card">
        <div className="panel-head"><b>Your identity</b><span className="status">Not live yet</span></div>
        <div className="body"><LeafGrid built={0} /><p className="muted" style={{ fontSize: 14 }}>The registry contract is not deployed yet. Deriving keys opens here once it is.</p></div>
      </div>
    );
  }
  if (!mounted || !address) {
    return (
      <div className="card">
        <div className="panel-head"><b>Your identity</b><span className="status">No wallet</span></div>
        <div className="body">
          <LeafGrid built={0} />
          <p className="muted" style={{ fontSize: 14 }}>Connect the wallet you launch with. Its signature is the starting point of your keys.</p>
          <div className="foot"><span className="msg">Signing the derivation message is free and is not a transaction.</span><ConnectButton className="btn btn-primary" /></div>
        </div>
      </div>
    );
  }

  const id = pq.identity;
  const reg = chain.data;
  const busy = pq.phase === "signing" || pq.phase === "deriving" || pq.phase === "building";
  const match = id && reg ? reg.root.toLowerCase() === pq.rootHex : null;
  let next: number | undefined;
  if (id && reg && match) {
    try {
      next = pickLeaf(window.localStorage, reg.root, reg.used);
    } catch {
      next = undefined;
    }
  }

  const register = () =>
    act.run("Registering", async () => {
      const root = pq.rootHex as Hex;
      const pubSeed = pq.pubSeedHex as Hex;
      const sig0 = pq.signLeaf(address, 0, D.registerPayload(pubSeed, root), "register identity");
      await write({ address: C.registry, abi: registryAbi, functionName: "register", args: [pubSeed, root, sig0] });
      await chain.refetch();
      return "Identity registered on-chain.";
    });

  return (
    <div className="card">
      <div className="panel-head">
        <b>Your identity</b>
        <span className={`status ${id ? (match === false ? "no" : reg ? "ok" : "wait") : reg ? "wait" : ""}`}>
          {id ? (match === false ? "Mismatch" : reg ? "Registered" : "Not registered") : reg ? "Registered · locked" : "Not derived"}
        </span>
      </div>
      <div className="body">
        <LeafGrid built={id ? 256 : pq.progress} used={match ? reg?.used : undefined} next={next} />
        {id ? (
          <div className="leaves-legend">
            <span><i style={{ background: "var(--mint)" }} />used on-chain</span>
            <span><i style={{ boxShadow: "inset 0 0 0 1.5px var(--mint)" }} />next free key</span>
            <span><i style={{ background: "rgba(81,232,155,.42)" }} />unused</span>
            <span><i style={{ background: "rgba(217,179,108,.5)" }} />kept for rotation</span>
          </div>
        ) : null}

        {!id ? (
          <>
            {busy ? (
              <div className="statusline">
                <Spinner />
                <div className="grow">
                  <b>{pq.phase === "signing" ? "Waiting for your wallet signature" : pq.phase === "deriving" ? "Deriving seeds" : `Building the key tree · ${pq.progress} / 256`}</b>
                  <span>{pq.phase === "building" ? "About 770,000 hashes, computed in this tab. Nothing is sent anywhere." : "The signature never leaves this tab."}</span>
                </div>
              </div>
            ) : (
              <div className="field">
                <label htmlFor="pqpass">Passphrase <span className="hint">optional</span></label>
                <input id="pqpass" type="password" autoComplete="off" placeholder="Leave empty for none" value={pass} onChange={(e) => setPass(e.target.value)} />
                <span className="hint">
                  A passphrase adds entropy that the wallet key never sees. It cannot be reset: the same wallet with another passphrase is another identity.
                </span>
              </div>
            )}
            {reg && !busy ? <div className="alert">This wallet already has a registered identity. Derive with the same passphrase you used when registering.</div> : null}
            {pq.error ? <div className="alert err">{pq.error}</div> : null}
            <div className="foot">
              <span className="msg">Your wallet signs one fixed message. It is not a transaction and costs nothing.</span>
              <button className="btn btn-primary" type="button" disabled={busy} onClick={() => { void pq.derive(pass); setPass(""); }}>Derive my keys</button>
            </div>
          </>
        ) : (
          <>
            <div>
              <span className="label">Post-quantum address</span>
              <div className="mono" style={{ fontSize: 15, marginTop: 4, overflowWrap: "anywhere" }}>{id.address}</div>
            </div>
            {match === false ? (
              <div className="alert err">
                The keys you just derived do not match the identity registered for this wallet (registered root {short(reg!.root, 10, 6)}, derived root {short(pq.rootHex!, 10, 6)}).
                Either the passphrase is different from the one used at registration, or this wallet does not sign deterministically. Nothing can be signed with these keys.
              </div>
            ) : reg ? (
              <div className="tiles">
                <div><span className="label">Keys used</span><b className="num">{usedCount(reg.used)} / 256</b></div>
                <div><span className="label">Next free key</span><b className="num">{next !== undefined ? `#${next}` : "none"}</b></div>
                <div><span className="label">Registered</span><b>{new Date(reg.registeredAt * 1000).toISOString().slice(0, 10)}</b></div>
              </div>
            ) : (
              <div className="alert">These keys exist only in this tab. Registering binds this wallet to the root of the tree; key #0 signs the registration and the contract verifies it.</div>
            )}
            {act.error ? <div className="alert err">{act.error}</div> : null}
            {act.done ? <div className="alert good">{act.done}</div> : null}
            <div className="foot">
              <span className="msg">{id.hardened ? "Derived with a passphrase." : "Derived without a passphrase."} Kept in memory until you close or reload this tab.</span>
              <div className="btnrow">
                <button className="btn btn-outline" type="button" onClick={pq.forget}>Forget keys</button>
                {!reg && chain.isSuccess ? (
                  <button className="btn btn-primary" type="button" disabled={Boolean(act.busy)} onClick={register}>{act.busy ? <><Spinner /> {act.busy}</> : "Register identity"}</button>
                ) : match ? (
                  <Link className="btn btn-primary" href="/launchpad/launch">Launch a token</Link>
                ) : null}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export function IdentitySection() {
  return (
    <section className="sec tight" id="identity">
      <div className="rail duo">
        <div className="copyc">
          <span className="eyebrow">Identity</span>
          <h2>256 one-time keys, derived in your browser.</h2>
          <p>
            A post-quantum identity is a Merkle tree of 256 WOTS+ keys. Each key signs exactly one message, then the registry marks it as used.
            The tree is rebuilt from a wallet signature each time you need it, so there is no new seed phrase to store.
          </p>
          <div className="statusline">
            <span className="sdot on" aria-hidden="true" />
            <div className="grow"><b>Verified by the contract, not by a server</b><span>The registry recomputes the Merkle root from the signature with keccak256 only. No elliptic curve is involved.</span></div>
          </div>
          <ul className="rules">
            <li><span>Scheme</span><span>WOTS+ (RFC 8391), w = 16, keccak256</span></li>
            <li><span>Keys per identity</span><span>256, one message each</span></li>
            <li><span>Signature</span><span>2,400 bytes</span></li>
            <li><span>Verification</span><span>On-chain, in the same transaction</span></li>
            <li><span>Key reuse</span><span>Refused by the registry bitmap</span></li>
            <li><span>Secrets</span><span>In this tab&apos;s memory only</span></li>
            <li><span>Cost</span><span>Gas only</span></li>
          </ul>
        </div>
        <IdentityPanel />
      </div>
    </section>
  );
}

export function WalletCheck() {
  const mounted = useMounted();
  const { address } = useAccount();
  const [input, setInput] = useState("");
  const [query, setQuery] = useState<string | undefined>();
  const [err, setErr] = useState<string | null>(null);
  const { data, isFetching, isError } = useWalletData(query);
  const id = data?.identity;
  const pq = id ? pqAddress(hexToBytes(id.pubSeed as Hex), hexToBytes(id.root as Hex)) : null;
  const check = (a: string) => {
    if (!isAddress(a)) return setErr("Enter a valid 0x address.");
    setErr(null);
    setQuery(a as Address);
  };
  return (
    <section className="sec tight" id="wallet">
      <div className="rail duo even">
        <div className="copyc">
          <span className="eyebrow">Wallet</span>
          <h2>Is this wallet quantum-safe?</h2>
          <p>Paste a {cfg.chainName} address or connect your wallet. Everything shown is read from the registry, the vault factory and the launchpad. No wallet is needed to look.</p>
          <form className="lookup" noValidate onSubmit={(e) => { e.preventDefault(); check(input.trim()); }}>
            <input className="input mono" type="text" autoComplete="off" spellCheck={false} placeholder={`0x… ${cfg.chainName} address`} aria-label="Wallet address" value={input} onChange={(e) => setInput(e.target.value)} />
            <button className="btn btn-primary" type="submit" disabled={!live}>Check</button>
          </form>
          {err ? <div className="alert err">{err}</div> : null}
          <div className="btnrow">
            {mounted && address ? (
              <button className="btn btn-outline" type="button" disabled={!live} onClick={() => { setInput(address); check(address); }}>Check my wallet</button>
            ) : (
              <ConnectButton className="btn btn-outline" />
            )}
          </div>
        </div>
        <div className="deep" aria-live="polite">
          <div className="panel-head">
            <span>{query ? query : "No address checked yet"}</span>
            {!live ? <span className="status">Not live yet</span> : query && data ? <span className={`status ${id ? "ok" : "no"}`}>{id ? "Identity registered" : "No identity"}</span> : isFetching ? <Spinner /> : null}
          </div>
          <div className="in">
            {!query || !data ? (
              <p className="muted" style={{ fontSize: 14 }}>
                {!live ? "The contracts are not deployed yet." : isError ? "Could not read this address. Try again." : isFetching ? "Reading the chain…" : "The result shows the identity bound to the wallet, how many of its 256 keys are used, its quantum vault and the tokens it launched."}
              </p>
            ) : (
              <>
                <div>
                  <span className="label">Post-quantum address</span>
                  <div className="bal addr">{pq ?? "None. This wallet has not registered an identity."}</div>
                </div>
                {id ? (
                  <>
                    <div>
                      <div className="meter"><i style={{ width: `${(id.used / 256) * 100}%` }} /></div>
                      <div className="meter-cap"><span>{id.used} of 256 keys used</span><span>registered {new Date(id.registeredAt * 1000).toISOString().slice(0, 10)}</span></div>
                    </div>
                    <div className="kvline"><span>Root</span><b className="mono">{short(id.root, 14, 10)}</b></div>
                  </>
                ) : null}
                <div className="tiles">
                  <div><span className="label">Quantum vault</span><b>{data.vault ? short(data.vault.address) : "None"}</b></div>
                  <div><span className="label">In the vault</span><b className="num">{data.vault ? `${fmtNum(data.vault.native, 4)} ${cfg.nativeSymbol}` : "—"}</b></div>
                  <div><span className="label">Tokens launched</span><b className="num">{data.launched.length}</b></div>
                </div>
                {data.vault && data.vault.tokens.length ? (
                  <div className="kvline"><span>Vault holds</span><b>{data.vault.tokens.slice(0, 6).map((t) => `${fmtNum(t.balance)} ${t.symbol}`).join(" · ")}</b></div>
                ) : null}
                {data.launched.length ? (
                  <div className="btnrow">
                    {data.launched.slice(0, 6).map((t) => (
                      <Link key={t.address} className="chip" href={`/launchpad/t/${t.address}`} style={{ padding: "6px 10px 6px 6px" }}>
                        <Avatar symbol={t.symbol} image={t.image} address={t.address} /><span className="sym">{t.symbol}</span>
                      </Link>
                    ))}
                  </div>
                ) : null}
                <p className="msg">
                  {id
                    ? "This wallet can sign launches with one-time hash-based keys. Funds are only protected by those keys while they sit in its quantum vault."
                    : "Without an identity this wallet cannot launch here. Anything it holds outside a quantum vault is protected by its ordinary wallet key only."}
                </p>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

export function RecentLaunches() {
  const { data } = useStateData();
  const now = useNow(30000);
  const rows = (data?.tokens ?? []).slice(0, 8);
  return (
    <section className="sec tight" id="launches">
      <div className="rail">
        <div className="ledger">
          <div className="ledger-head"><h2>Recent launches</h2><Link href="/launchpad">All tokens →</Link></div>
          <div className="table-scroll">
            <table>
              <thead><tr><th>Time</th><th>Token</th><th>Mode</th><th>Creator</th><th className="r">Market cap</th><th className="r">Key</th><th className="r">Transaction</th></tr></thead>
              <tbody>
                {rows.length ? rows.map((t) => (
                  <tr key={t.address}>
                    <td title={utc(t.ts)}>{now ? ago(t.ts, now) : utc(t.ts)}</td>
                    <td><Link className="tok" href={`/launchpad/t/${t.address}`}><Avatar symbol={t.symbol} image={t.image} address={t.address} />{t.symbol}</Link></td>
                    <td><span className="tags"><Tags flags={t.flags} graduated={t.graduated} /></span></td>
                    <td className="mono">{short(t.creator)}</td>
                    <td className="r num"><b>{fmtMcap(t)}</b></td>
                    <td className="r num">#{t.leaf}</td>
                    <td className="r">{explorerAddress(t.address) ? <a href={`${cfg.explorerUrl}/tx/${t.tx}`} target="_blank" rel="noopener noreferrer" aria-label="View transaction">→</a> : <span className="mono" title={t.tx}>{short(t.tx, 6, 4)}</span>}</td>
                  </tr>
                )) : (
                  <tr><td className="empty-row" colSpan={7}>{!live ? "Not live yet." : data ? "No launch yet." : "Loading…"}</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
        <p className="note">Each row is one launch transaction. &quot;Key&quot; is the one-time key of the creator&apos;s identity that signed it.</p>
      </div>
    </section>
  );
}

const FAQ: [string, string][] = [
  ["What is Q-day, and why hash-based keys?", "Q-day is the day a quantum computer can derive a private key from an elliptic-curve public key, which is what wallets use today. WOTS+ signatures rely only on a hash function (keccak256 here), for which no comparable quantum shortcut is known. A token signed this way keeps a provenance that does not depend on any elliptic curve."],
  ["Do I need a new seed phrase?", "No. Your keys are derived from a signature made by your existing wallet over a fixed message, plus an optional passphrase. They are rebuilt in your browser whenever you need them and kept in memory only. This requires a wallet that signs deterministically, which the common ones do."],
  ["What does \"one-time key\" mean?", "A WOTS+ key is only safe for a single message. Each identity has 256 of them. When a key signs a launch, the registry verifies the signature and marks the key as used in the same transaction; it refuses that key forever after. This site also refuses to sign two different messages with one key."],
  ["What if I lose my passphrase?", "It cannot be reset: nobody stores it. The same wallet with another passphrase derives a different identity, which will not match the one registered on-chain. Without the passphrase you cannot sign new launches with that identity or move funds out of its vault. Tokens already launched keep trading."],
  ["Can the team touch my vault?", "No. A quantum vault has no owner, no pause and no upgrade path. Funds leave only with a valid hash-based signature from the vault's current key, and the recipient and amount are part of the signed message. The wallet that pays gas has no rights over the vault, and neither does anyone else."],
  ["What happens to fees?", `Every pool charges the fee its creator chose at launch, between 0.1% and 10%. The part taken in the token is burned. The part taken in ${cfg.nativeSymbol} goes to the revenue contract, which splits it between buying back and burning the platform token, the quantum pool depositors and the treasury, at rates readable on-chain. In rewards mode, half of the ${cfg.nativeSymbol} part is paid to the quantum vaults holding the token instead.`],
  ["What do Standard, Quantum, Rewards and Sealed mean?", "Standard: the creator's own purchase at launch goes to their wallet. Quantum: it goes to their quantum vault. Rewards: half of the coin-side fees of that token is paid to the vaults that hold it, claimable only into the vault. Sealed: the launch is first committed on-chain in encrypted form and can only be executed 60 seconds later."],
  ["Is my wallet itself protected?", "No. Transactions are still sent by an ordinary wallet, and the chain itself uses today's cryptography. What the hash-based keys protect is the attestation of each token and the funds held in a quantum vault or a quantum pool position."],
];

export function Faq() {
  return (
    <section className="sec tight">
      <div className="rail">
        <div className="sec-left"><div><h2>Questions</h2></div></div>
        <div className="faq">
          {FAQ.map(([q, a]) => <details key={q}><summary>{q}</summary><p>{a}</p></details>)}
        </div>
      </div>
    </section>
  );
}
