"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { formatEther, isAddress, parseEther, type Address, type Hex } from "viem";
import { useAccount } from "wagmi";
import { poolAbi, revenueAbi } from "@pq/abis";
import * as D from "@pq/digests";
import { KeyDomain } from "@pq/identity";
import { C, cfg, explorerTx, live } from "@/lib/config";
import { fmtNum, fmtValue, short, utc } from "@/lib/format";
import { useAction, useMounted, useNow, useSend, useStateData } from "@/lib/hooks";
import { useChainIdentity, useIdentity } from "@/lib/identity";
import { clearPending, loadPending, savePending } from "@/lib/pending";
import { publicClient } from "@/lib/wagmi";
import { ConnectButton } from "../Chrome";
import { Spinner } from "../ui";
import SubNav from "./SubNav";

type PendingPool = { to: Address; amount: string; deadline: string; next: Hex };

function PoolPanel() {
  const mounted = useMounted();
  const { address } = useAccount();
  const pq = useIdentity();
  const chainId = useChainIdentity(mounted ? address : undefined);
  const keysMatch = Boolean(pq.identity && chainId.data && chainId.data.root.toLowerCase() === pq.rootHex);
  const { write } = useSend();
  const act = useAction();
  const now = useNow(5000);
  const [dep, setDep] = useState("");
  const [amount, setAmount] = useState("");
  const [to, setTo] = useState("");
  const [tick, setTick] = useState(0);
  const id = pq.identity;
  const posId = id ? pq.subHash(KeyDomain.Pool, 0) : null;

  const pos = useQuery({
    queryKey: ["poolpos", posId],
    enabled: live && Boolean(posId),
    refetchInterval: 10000,
    queryFn: async () => {
      const [p, claimable] = await Promise.all([
        publicClient.readContract({ address: C.pool, abi: poolAbi, functionName: "positions", args: [posId as Hex] }),
        publicClient.readContract({ address: C.pool, abi: poolAbi, functionName: "claimable", args: [posId as Hex] }),
      ]);
      return { pubKeyHash: p[0], amount: p[1], nonce: p[4], claimable };
    },
  });
  const nonce = pos.data ? Number(pos.data.nonce) : 0;
  const pendKey = posId ? `pool:${cfg.chainId}:${posId}:${nonce}` : "";
  const [pending, setPending] = useState<PendingPool | null>(null);
  useEffect(() => {
    setPending(pendKey ? loadPending<PendingPool>(pendKey) : null);
  }, [pendKey, tick]);
  useEffect(() => {
    if (address && !to) setTo(address);
  }, [address, to]);

  if (!live) return <div className="deep"><div className="panel-head"><span>Quantum pool</span><span className="status">Not live yet</span></div><div className="in"><p className="muted" style={{ fontSize: 14 }}>The pool contract is not deployed yet.</p></div></div>;
  if (!mounted || !address) {
    return (
      <div className="deep">
        <div className="panel-head"><span>Quantum pool</span><span className="status">No wallet</span></div>
        <div className="in"><div><span className="label">Your position</span><div className="bal num">—</div></div><div className="foot"><span className="msg">Connect a wallet to open your position.</span><ConnectButton className="btn btn-primary" /></div></div>
      </div>
    );
  }
  if (!id || !posId) {
    return (
      <div className="deep">
        <div className="panel-head"><span>Quantum pool</span><span className="status">Keys needed</span></div>
        <div className="in">
          <div><span className="label">Your position</span><div className="bal num">—</div></div>
          <div className="alert">A position is identified by a key derived from your identity. <Link href="/#identity">Derive your keys in the Identity section</Link>, then come back: they stay in this tab.</div>
        </div>
      </div>
    );
  }

  const deposit = () =>
    act.run("Depositing", async () => {
      const v = parseEther(dep || "0");
      if (v <= 0n) throw new Error("Enter an amount.");
      // a position bound to keys that cannot be derived again could never be withdrawn
      if (!keysMatch) throw new Error("Register your identity first (Identity section): the position must be bound to keys you can derive again.");
      await write({ address: C.pool, abi: poolAbi, functionName: "deposit", args: [posId], value: v });
      setDep("");
      await pos.refetch();
      return `Deposited ${dep} ${cfg.nativeSymbol}.`;
    });

  const send = async (p: PendingPool) => {
    const fresh = await publicClient.readContract({ address: C.pool, abi: poolAbi, functionName: "positions", args: [posId] });
    const n = Number(fresh[4]);
    if (pq.subHash(KeyDomain.Pool, n).toLowerCase() !== fresh[0].toLowerCase()) throw new Error("The keys in this tab do not control this position.");
    const digest = D.poolWithdrawDigest({ chainId: BigInt(cfg.chainId), pool: C.pool, position: posId, nonce: BigInt(n), to: p.to, amount: BigInt(p.amount), deadline: BigInt(p.deadline), nextPubKeyHash: p.next });
    const key = `pool:${cfg.chainId}:${posId}:${n}`;
    savePending(key, p);
    setTick((t) => t + 1);
    const sig = pq.subSign(`${C.pool}:${posId}`, KeyDomain.Pool, n, digest, `pool withdraw ${formatEther(BigInt(p.amount))} to ${p.to}`);
    await write({ address: C.pool, abi: poolAbi, functionName: "withdraw", args: [posId, p.to, BigInt(p.amount), BigInt(p.deadline), p.next, sig] });
    clearPending(key);
    setTick((t) => t + 1);
    await pos.refetch();
    return BigInt(p.amount) === 0n ? "Rewards claimed." : `Withdrew ${formatEther(BigInt(p.amount))} ${cfg.nativeSymbol} and the position's rewards.`;
  };

  const withdraw = (onlyRewards: boolean) =>
    act.run(onlyRewards ? "Claiming" : "Signing withdrawal", async () => {
      if (!isAddress(to)) throw new Error("Recipient is not a valid address.");
      const v = onlyRewards ? 0n : parseEther(amount || "0");
      if (!onlyRewards && v <= 0n) throw new Error("Enter an amount.");
      if (v > (pos.data?.amount ?? 0n)) throw new Error("Amount is larger than the position.");
      // everything that could make the transaction revert is checked BEFORE the one-time key signs:
      // a pool key that signed a withdrawal can only ever send that same withdrawal
      if (BigInt(to) === 0n || to.toLowerCase() === C.pool.toLowerCase()) throw new Error("This recipient cannot receive the withdrawal.");
      try {
        await publicClient.call({ account: C.pool, to: to as Address, value: v });
      } catch {
        throw new Error(`This recipient refuses ${cfg.nativeSymbol} transfers. Use a wallet address.`);
      }
      const block = await publicClient.getBlock();
      const fresh = await publicClient.readContract({ address: C.pool, abi: poolAbi, functionName: "positions", args: [posId] });
      const n = Number(fresh[4]);
      // deadline far in the future for the same reason: the signed message must never expire
      const msg = await send({ to: to as Address, amount: v.toString(), deadline: (block.timestamp + 3650n * 86400n).toString(), next: pq.subHash(KeyDomain.Pool, n + 1) });
      setAmount("");
      return msg;
    });

  const d = pos.data;
  const expired = pending ? Number(pending.deadline) < now : false;
  return (
    <div className="deep" aria-live="polite">
      <div className="panel-head"><span>Position {short(posId, 10, 8)}</span><span className={`status ${d && d.amount > 0n ? "ok" : ""}`}>{d ? `Key #${nonce}` : "…"}</span></div>
      <div className="in">
        <div><span className="label">Your deposit</span><div className="bal num">{d ? fmtNum(Number(formatEther(d.amount)), 4) : "—"} {cfg.nativeSymbol}</div></div>
        <div className="tiles two">
          <div><span className="label">Claimable revenue</span><b className="num">{d ? fmtNum(Number(formatEther(d.claimable)), 6) : "—"} {cfg.nativeSymbol}</b></div>
          <div><span className="label">Withdrawals made</span><b className="num">{d ? nonce : "—"}</b></div>
        </div>
        <div className="field">
          <label htmlFor="pdep">Deposit {cfg.nativeSymbol}</label>
          <div className="lookup">
            <input id="pdep" className="input" type="text" inputMode="decimal" placeholder="0.0" value={dep} onChange={(e) => setDep(e.target.value.replace(/[^0-9.]/g, ""))} />
            <button className="btn btn-outline" type="button" disabled={Boolean(act.busy)} onClick={deposit}>Deposit</button>
          </div>
        </div>
        {pending ? (
          <div className={`alert ${expired ? "err" : "warn"}`}>
            {expired
              ? `Key #${nonce} signed a withdrawal that expired before it was mined. A one-time key cannot sign a second message, and a pool position has no recovery key.`
              : `Key #${nonce} already signed a withdrawal of ${formatEther(BigInt(pending.amount))} ${cfg.nativeSymbol} to ${short(pending.to)} that is not mined yet. It can only be sent again unchanged.`}
          </div>
        ) : (
          <div className="field">
            <span className="flabel">Withdraw <span className="hint">signed with one-time key #{nonce}</span></span>
            <div style={{ position: "relative" }}>
              <input className="input" type="text" inputMode="decimal" placeholder="Amount" aria-label="Amount" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} />
              <button type="button" onClick={() => d && setAmount(formatEther(d.amount))} style={{ position: "absolute", right: 10, top: 13, border: 0, background: "none", fontSize: 11, fontWeight: 700, letterSpacing: ".1em" }}>MAX</button>
            </div>
            <input className="input mono" type="text" placeholder="Recipient 0x…" aria-label="Recipient" value={to} onChange={(e) => setTo(e.target.value.trim())} />
            <span className="hint">A withdrawal also pays out the position&apos;s claimable revenue to the same recipient.</span>
          </div>
        )}
        {act.error ? <div className="alert err">{act.error}</div> : null}
        {act.done ? <div className="alert good">{act.done}</div> : null}
        <div className="foot">
          <span className="msg">Each withdrawal spends the current key and installs the next one.</span>
          {pending ? (
            <button className="btn btn-primary" type="button" disabled={expired || Boolean(act.busy)} onClick={() => act.run("Sending again", () => send(pending))}>{act.busy ? <><Spinner /> {act.busy}</> : "Send it again"}</button>
          ) : (
            <div className="btnrow">
              <button className="btn btn-outline" type="button" disabled={Boolean(act.busy) || !d || d.claimable === 0n} onClick={() => withdraw(true)}>Claim only</button>
              <button className="btn btn-primary" type="button" disabled={Boolean(act.busy) || !d || d.amount === 0n} onClick={() => withdraw(false)}>{act.busy ? <><Spinner /> {act.busy}</> : "Sign and withdraw"}</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function Revenue() {
  const { data } = useStateData();
  const mounted = useMounted();
  const { address } = useAccount();
  const { write } = useSend();
  const act = useAction();
  const rev = data?.revenue;
  const live_ = live;
  const usd = data?.nativeUsd ?? null;
  const v = (x: string) => (live_ && rev ? x : "—");
  const parts = rev
    ? [
        { k: "Buyback and burn of the platform token", bps: rev.buybackBps, c: "var(--mint)" },
        { k: "Quantum pool depositors", bps: rev.poolBps, c: "#d9b36c" },
        { k: "Treasury", bps: 10000 - rev.buybackBps - rev.poolBps, c: "#6e8882" },
      ]
    : [];
  const distribute = () =>
    act.run("Distributing", async () => {
      await write({ address: C.revenue, abi: revenueAbi, functionName: "distribute" });
      return "Revenue distributed.";
    });
  return (
    <main id="top">
      <section className="lp-head">
        <div className="rail">
          <SubNav active="revenue" />
          <span className="eyebrow">Revenue router · {cfg.chainName}</span>
          <h1>Where the platform&apos;s revenue goes</h1>
          <p className="sub">The {cfg.nativeSymbol} side of pool fees lands in one contract. Anyone can trigger its distribution; the split is set on-chain.</p>
        </div>
      </section>
      <div className="rail lp-wrap">
        <div className="kpis">
          <div className="kpi inv"><span className="label">Distributed</span><b className="num">{v(fmtValue(rev?.totalDistributed ?? 0, usd))}</b><span>{v(`${fmtNum(rev?.totalDistributed ?? 0, 4)} ${cfg.nativeSymbol}`)} split so far</span></div>
          <div className="kpi"><span className="label">Burned by buybacks</span><b className="num">{v(fmtNum(rev?.totalBurned ?? 0))}</b><span>{v(`${fmtNum(rev?.totalBuybackSpent ?? 0, 4)} ${cfg.nativeSymbol} spent`)} · reserve {v(fmtNum(rev?.buybackReserve ?? 0, 4))}</span></div>
          <div className="kpi"><span className="label">To pool depositors</span><b className="num">{v(`${fmtNum(rev?.totalToPool ?? 0, 4)} ${cfg.nativeSymbol}`)}</b><span>{v(`${fmtNum(rev?.poolDeposits ?? 0, 2)} ${cfg.nativeSymbol} deposited · ${rev?.poolDepositors ?? 0} position${rev?.poolDepositors === 1 ? "" : "s"} opened`)}</span></div>
          <div className="kpi"><span className="label">To treasury</span><b className="num">{v(`${fmtNum(rev?.totalToTreasury ?? 0, 4)} ${cfg.nativeSymbol}`)}</b><span>the remainder of each distribution</span></div>
        </div>
        <section className="feebar" style={{ marginTop: 0 }}>
          <div className="feebar-head">
            <span className="label">Split of each distribution · read from the contract</span>
            {live_ && rev ? <span className="tag">{fmtNum(rev.pending, 5)} {cfg.nativeSymbol} waiting</span> : <span className="tag">{live_ === false ? "Not live yet" : "Loading…"}</span>}
          </div>
          {rev ? (
            <>
              <div className="stack">{parts.filter((p) => p.bps > 0).map((p) => <i key={p.k} style={{ flexGrow: p.bps, flexBasis: 0, background: p.c }} />)}</div>
              <div className="fee-legend">{parts.map((p) => <span key={p.k}><i style={{ background: p.c }} /><b>{p.bps / 100}%</b> {p.k}</span>)}</div>
              <p className="note" style={{ marginTop: 0 }}>
                {rev.platformToken ? `Platform token: $${rev.platformSymbol ?? short(rev.platformToken)}.` : "No platform token is set yet: until then the buyback share goes to the treasury."}
                {rev.poolDeposits > 0 ? "" : " The pool has no deposit: until then its share goes to the treasury."}
              </p>
            </>
          ) : <p className="note" style={{ marginTop: 0 }}>The split appears here once the revenue contract is deployed.</p>}
          <div className="foot">
            <span className={`msg ${act.error ? "err" : act.done ? "good" : ""}`}>{act.error ?? act.done ?? "distribute() can be called by anyone. It sends each share to its destination."}</span>
            {mounted && address ? (
              <button className="btn btn-outline" type="button" disabled={!live || Boolean(act.busy) || !rev || rev.pending === 0} onClick={distribute}>{act.busy ? <><Spinner /> {act.busy}</> : "Distribute now"}</button>
            ) : <ConnectButton className="btn btn-outline" />}
          </div>
        </section>
        <div className="duo even" id="pool" style={{ scrollMarginTop: 92 }}>
          <div className="copyc">
            <span className="eyebrow">Quantum pool</span>
            <h2>Deposits that share the pool&apos;s part of the revenue.</h2>
            <p>
              Deposit {cfg.nativeSymbol} into a position identified by one of your one-time keys. Each distribution sends the pool&apos;s share to the positions present, pro rata to their deposit.
              Deposits and revenue leave only with a hash-based signature; the contract has no owner. The amount received depends on the revenue of the platform and on the other deposits, and can be zero.
            </p>
            <ul className="rules">
              <li><span>Position id</span><span>Commitment of your pool key #0</span></li>
              <li><span>Withdrawal</span><span>Signed by the position&apos;s current key</span></li>
              <li><span>Revenue</span><span>Paid out with each withdrawal</span></li>
              <li><span>Lock-up</span><span>None</span></li>
            </ul>
            <div className="ministats">
              <div><span>Deposited</span><b className="num">{v(`${fmtNum(rev?.poolDeposits ?? 0, 2)}`)}</b></div>
              <div><span>Positions opened</span><b className="num">{v(String(rev?.poolDepositors ?? 0))}</b></div>
              <div><span>Revenue received</span><b className="num">{v(fmtNum(rev?.poolRewards ?? 0, 4))}</b></div>
            </div>
          </div>
          <PoolPanel />
        </div>
        <div className="ledger">
          <div className="ledger-head"><h2>Recent distributions</h2></div>
          <div className="table-scroll">
            <table>
              <thead><tr><th>Time</th><th className="r">To buyback</th><th className="r">To pool</th><th className="r">To treasury</th><th className="r">Transaction</th></tr></thead>
              <tbody>
                {data?.distributions.length ? data.distributions.map((x) => (
                  <tr key={x.tx}>
                    <td>{utc(x.ts)}</td>
                    <td className="r num">{fmtNum(x.toBuyback, 5)} {cfg.nativeSymbol}</td>
                    <td className="r num">{fmtNum(x.toPool, 5)} {cfg.nativeSymbol}</td>
                    <td className="r num">{fmtNum(x.toTreasury, 5)} {cfg.nativeSymbol}</td>
                    <td className="r">{explorerTx(x.tx) ? <a href={explorerTx(x.tx)} target="_blank" rel="noopener noreferrer">→</a> : <span className="mono">{short(x.tx, 6, 4)}</span>}</td>
                  </tr>
                )) : <tr><td className="empty-row" colSpan={5}>{live_ === false ? "Not live yet." : "No distribution yet."}</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
        {data?.buybacks.length ? (
          <div className="ledger">
            <div className="ledger-head"><h2>Buybacks</h2></div>
            <div className="table-scroll">
              <table>
                <thead><tr><th>Time</th><th className="r">Spent</th><th className="r">Burned</th><th className="r">Transaction</th></tr></thead>
                <tbody>
                  {data.buybacks.map((x) => (
                    <tr key={x.tx}><td>{utc(x.ts)}</td><td className="r num">{fmtNum(x.spent, 5)} {cfg.nativeSymbol}</td><td className="r num">{fmtNum(x.burned)}</td><td className="r">{explorerTx(x.tx) ? <a href={explorerTx(x.tx)} target="_blank" rel="noopener noreferrer">→</a> : <span className="mono">{short(x.tx, 6, 4)}</span>}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
      </div>
    </main>
  );
}
