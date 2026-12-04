"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { decodeFunctionData, erc20Abi, formatUnits, hexToBytes, parseUnits, type Address, type Hex } from "viem";
import { useAccount } from "wagmi";
import { launchpadAbi, registryAbi, tokenAbi } from "@pq/abis";
import * as D from "@pq/digests";
import { verify as xmssVerify } from "@pq/xmss";
import { C, cfg, explorerAddress, explorerTx, live, ZERO } from "@/lib/config";
import { feeParts, pct } from "@/lib/fees";
import { ago, errText, fmtNum, fmtPct, fmtUsd, short } from "@/lib/format";
import { useAction, useMounted, useNow, useSend, useTokenData, useWalletData } from "@/lib/hooks";
import { useStateData } from "@/lib/hooks";
import type { TokenDetail, TokenView } from "@/lib/types";
import { publicClient } from "@/lib/wagmi";
import { ConnectButton } from "../Chrome";
import { Avatar, CopyButton, Spinner, Tags } from "../ui";
import SubNav from "./SubNav";

const SLIPS = [1, 3, 5, 10];
const money = (quoteAmount: number, t: TokenView, usd: number | null) => (usd && t.quote === ZERO ? fmtUsd(quoteAmount * usd) : `${fmtNum(quoteAmount)} ${t.quoteSymbol}`);

function Chart({ detail, mcapNow }: { detail: TokenDetail; mcapNow: number }) {
  const t = detail.token;
  const usd = t.quote === ZERO ? detail.nativeUsd : null;
  const k = usd ?? 1;
  const box = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const pts = useMemo(() => {
    const raw = detail.chart.map((p) => ({ ts: p.ts, v: p.mcap * k }));
    const last = raw[raw.length - 1];
    const end = Math.max(Math.floor(Date.now() / 1000), last.ts + 1);
    return [...raw, { ts: end, v: mcapNow * k }];
  }, [detail.chart, k, mcapNow]);
  const W = 800;
  const H = 300;
  const padR = 64;
  const padT = 14;
  const padB = 22;
  const t0 = pts[0].ts;
  const t1 = pts[pts.length - 1].ts;
  const lo = Math.min(...pts.map((p) => p.v));
  const hi = Math.max(...pts.map((p) => p.v));
  const span = hi - lo || hi || 1;
  const min = Math.max(0, lo - span * 0.12);
  const max = hi + span * 0.12;
  const X = (ts: number) => ((ts - t0) / (t1 - t0 || 1)) * (W - padR);
  const Y = (v: number) => padT + (1 - (v - min) / (max - min)) * (H - padT - padB);
  // step line: the price holds until the next trade
  let d = `M0 ${Y(pts[0].v).toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) d += ` H${X(pts[i].ts).toFixed(1)} V${Y(pts[i].v).toFixed(1)}`;
  const grid = [0, 0.5, 1].map((f) => min + (max - min) * f);
  const fmt = (v: number) => (usd ? fmtUsd(v) : `${fmtNum(v)} ${t.quoteSymbol}`);
  const hp = hover !== null ? pts[hover] : null;
  return (
    <div
      className="chart"
      ref={box}
      onMouseLeave={() => setHover(null)}
      onMouseMove={(e) => {
        const r = box.current!.getBoundingClientRect();
        const ts = t0 + (((e.clientX - r.left - 8) / (r.width - 16)) * W / (W - padR)) * (t1 - t0);
        let best = 0;
        for (let i = 0; i < pts.length; i++) if (pts[i].ts <= ts) best = i;
        setHover(best);
      }}
    >
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Market cap over time">
        {grid.map((g) => <line key={g} x1="0" x2={W - padR} y1={Y(g)} y2={Y(g)} stroke="var(--line)" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
        <path d={`${d} V${H - padB} H0 Z`} fill="var(--mint)" opacity=".08" />
        <path d={d} fill="none" stroke="var(--mint)" strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
        {hp ? <line x1={X(hp.ts)} x2={X(hp.ts)} y1={padT} y2={H - padB} stroke="var(--line-strong)" strokeWidth="1" vectorEffect="non-scaling-stroke" /> : null}
      </svg>
      {grid.map((g) => <span key={g} className="num" style={{ position: "absolute", right: 12, top: `calc(${(Y(g) / H) * 100}% - 12px)`, fontSize: 11, color: "var(--faint)" }}>{fmt(g)}</span>)}
      {hp ? <div className="tip num" style={{ left: `clamp(70px, ${(X(hp.ts) / W) * 100}%, calc(100% - 130px))` }}><b>{fmt(hp.v)}</b> · {new Date(hp.ts * 1000).toISOString().slice(5, 16).replace("T", " ")} UTC</div> : null}
    </div>
  );
}

function TradePanel({ t, onDone }: { t: TokenView; onDone: () => void }) {
  const mounted = useMounted();
  const { address } = useAccount();
  const { write } = useSend();
  const act = useAction();
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [slip, setSlip] = useState(3);
  const [input, setInput] = useState("");
  const [quote, setQuote] = useState<{ out: bigint; exact: boolean } | null>(null);
  const [quoting, setQuoting] = useState(false);
  const token = t.address as Address;
  const native = t.quote === ZERO;
  const qd = t.quoteDecimals;

  const bal = useQuery({
    queryKey: ["bal", token, address],
    enabled: live && mounted && Boolean(address),
    refetchInterval: 8000,
    queryFn: async () => {
      const a = address as Address;
      const [coin, tok, allowance] = await Promise.all([
        native ? publicClient.getBalance({ address: a }) : publicClient.readContract({ address: t.quote as Address, abi: erc20Abi, functionName: "balanceOf", args: [a] }),
        publicClient.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [a] }),
        publicClient.readContract({ address: token, abi: tokenAbi, functionName: "allowance", args: [a, C.launchpad] }),
      ]);
      return { coin, tok, allowance };
    },
  });

  const amountIn = useMemo(() => {
    try {
      return input ? parseUnits(input, side === "buy" ? qd : 18) : 0n;
    } catch {
      return 0n;
    }
  }, [input, side, qd]);

  useEffect(() => {
    setQuote(null);
    if (amountIn <= 0n) return;
    let stale = false;
    setQuoting(true);
    const h = setTimeout(async () => {
      try {
        if (side === "buy") {
          const account = (address ?? "0x000000000000000000000000000000000000dEaD") as Address;
          const r = await publicClient.simulateContract({
            address: C.launchpad, abi: launchpadAbi, functionName: "buy", args: [token, amountIn, 0n], account,
            value: native ? amountIn : 0n,
            ...(native ? { stateOverride: [{ address: account, balance: amountIn * 2n + 10n ** 20n }] } : {}),
          });
          if (!stale) setQuote({ out: r.result, exact: true });
        } else {
          try {
            const r = await publicClient.simulateContract({ address: C.launchpad, abi: launchpadAbi, functionName: "sell", args: [token, amountIn, 0n], account: address as Address });
            if (!stale) setQuote({ out: r.result, exact: true });
          } catch {
            // not approved yet (or no wallet): estimate from the pool price, pool fee included
            const est = (Number(formatUnits(amountIn, 18)) * t.price * (1 - t.fee / 1e6)).toFixed(Math.min(qd, 12));
            if (!stale) setQuote({ out: parseUnits(est, qd), exact: false });
          }
        }
      } catch {
        if (!stale) setQuote(null);
      } finally {
        if (!stale) setQuoting(false);
      }
    }, 350);
    return () => {
      stale = true;
      clearTimeout(h);
    };
  }, [amountIn, side, address, token, native, qd, t.price, t.fee]);

  const minOut = quote ? (quote.out * BigInt(100 - slip)) / 100n : 0n;
  const outDec = side === "buy" ? 18 : qd;
  const outSym = side === "buy" ? t.symbol : t.quoteSymbol;
  const inSym = side === "buy" ? t.quoteSymbol : t.symbol;
  const inBal = bal.data ? (side === "buy" ? bal.data.coin : bal.data.tok) : null;

  const go = () =>
    act.run(side === "buy" ? "Buying" : "Selling", async () => {
      if (amountIn <= 0n) throw new Error("Enter an amount.");
      if (inBal !== null && amountIn > inBal) throw new Error(`Amount is larger than your ${inSym} balance.`);
      if (side === "buy") {
        if (!native) {
          const allowance = await publicClient.readContract({ address: t.quote as Address, abi: erc20Abi, functionName: "allowance", args: [address as Address, C.launchpad] });
          if (allowance < amountIn) await write({ address: t.quote as Address, abi: erc20Abi, functionName: "approve", args: [C.launchpad, amountIn] });
        }
        const sim = await publicClient.simulateContract({ address: C.launchpad, abi: launchpadAbi, functionName: "buy", args: [token, amountIn, 0n], account: address as Address, value: native ? amountIn : 0n });
        const min = (sim.result * BigInt(100 - slip)) / 100n;
        await write({ address: C.launchpad, abi: launchpadAbi, functionName: "buy", args: [token, amountIn, min], value: native ? amountIn : 0n });
        setInput("");
        return `Bought about ${fmtNum(Number(formatUnits(sim.result, 18)))} ${t.symbol}.`;
      }
      const allowance = await publicClient.readContract({ address: token, abi: tokenAbi, functionName: "allowance", args: [address as Address, C.launchpad] });
      if (allowance < amountIn) await write({ address: token, abi: tokenAbi, functionName: "approve", args: [C.launchpad, amountIn] });
      const sim = await publicClient.simulateContract({ address: C.launchpad, abi: launchpadAbi, functionName: "sell", args: [token, amountIn, 0n], account: address as Address });
      const min = (sim.result * BigInt(100 - slip)) / 100n;
      await write({ address: C.launchpad, abi: launchpadAbi, functionName: "sell", args: [token, amountIn, min] });
      setInput("");
      return `Sold for about ${fmtNum(Number(formatUnits(sim.result, qd)), 4)} ${t.quoteSymbol}.`;
    }).then(() => {
      void bal.refetch();
      onDone();
    });

  const needsApproval = side === "sell" && bal.data && amountIn > 0n && bal.data.allowance < amountIn;
  return (
    <div className="card">
      <div className="trade">
        <div className="trade-top">
          <div className="bs" role="group" aria-label="Side">
            <button type="button" className={`buy${side === "buy" ? " on" : ""}`} onClick={() => { setSide("buy"); setInput(""); act.reset(); }}>Buy</button>
            <button type="button" className={`sell${side === "sell" ? " on" : ""}`} onClick={() => { setSide("sell"); setInput(""); act.reset(); }}>Sell</button>
          </div>
          <div className="slip" role="group" aria-label="Slippage"><span>Slippage</span>{SLIPS.map((s) => <button key={s} type="button" className={slip === s ? "on" : ""} onClick={() => setSlip(s)}>{s}%</button>)}</div>
        </div>
        <div className="io">
          <div className="io-top"><span>You pay</span>{inBal !== null ? <span>Balance {fmtNum(Number(formatUnits(inBal, side === "buy" ? qd : 18)), 4)}{side === "sell" ? <> · <button type="button" onClick={() => setInput(formatUnits(inBal, 18))}>MAX</button></> : null}</span> : null}</div>
          <div className="io-row"><input type="text" inputMode="decimal" placeholder="0" aria-label="Amount to pay" value={input} onChange={(e) => setInput(e.target.value.replace(/[^0-9.]/g, ""))} /><span className="cur">{inSym}</span></div>
        </div>
        <div className="io">
          <div className="io-top"><span>You receive</span><span>{pct(t.fee / 10000)} pool fee included</span></div>
          <div className="io-row"><input type="text" readOnly aria-label="Amount received" placeholder="0" value={quote ? `${quote.exact ? "" : "≈ "}${fmtNum(Number(formatUnits(quote.out, outDec)), 4)}` : quoting && amountIn > 0n ? "…" : ""} /><span className="cur">{outSym}</span></div>
        </div>
        <div className="quick">
          {side === "buy"
            ? ["0.1", "0.5", "1", "5"].map((v) => <button key={v} type="button" className={input === v ? "on" : ""} onClick={() => setInput(v)}>{v} {t.quoteSymbol}</button>)
            : [25, 50, 75, 100].map((p) => <button key={p} type="button" disabled={!bal.data} onClick={() => bal.data && setInput(formatUnits((bal.data.tok * BigInt(p)) / 100n, 18))}>{p}%</button>)}
        </div>
        <div className="kvline"><span>Min received</span><b className="num">{quote ? `${quote.exact ? "" : "≈ "}${fmtNum(Number(formatUnits(minOut, outDec)), 4)} ${outSym}` : "—"}</b></div>
        {needsApproval ? <div className="kvline"><span>Two transactions</span><b>approve {t.symbol}, then sell</b></div> : null}
        {act.error ? <div className="alert err">{act.error}</div> : null}
        {act.done ? <div className="alert good">{act.done}</div> : null}
        {!live ? <button className="btn btn-primary btn-block" type="button" disabled>Not live yet</button>
          : !mounted || !address ? <ConnectButton className="btn btn-primary btn-block" block />
          : <button className="btn btn-primary btn-block" type="button" disabled={Boolean(act.busy) || amountIn <= 0n} onClick={go}>{act.busy ? <><Spinner /> {act.busy}</> : side === "buy" ? `Buy ${t.symbol}` : needsApproval ? `Approve and sell ${t.symbol}` : `Sell ${t.symbol}`}</button>}
      </div>
    </div>
  );
}

type Verdict = { local: boolean; onchain: boolean; address: boolean; bytes: number; ms: number };

function Attestation({ detail }: { detail: TokenDetail }) {
  const t = detail.token;
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Verdict | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const verify = async () => {
    setBusy(true);
    setErr(null);
    setRes(null);
    try {
      const tx = await publicClient.getTransaction({ hash: t.tx as Hex });
      if (tx.to?.toLowerCase() !== C.launchpad.toLowerCase()) throw new Error("This token was launched through another contract: its launch calldata cannot be decoded here.");
      const dec = decodeFunctionData({ abi: launchpadAbi, data: tx.input });
      if (dec.functionName !== "launch") throw new Error("The creation transaction is not a launch call.");
      const [p, leaf, sig] = dec.args;
      const root = t.root as Hex;
      let pubSeed = detail.pubSeed as Hex | null;
      if (!pubSeed) {
        const idn = await publicClient.readContract({ address: C.registry, abi: registryAbi, functionName: "identityOf", args: [tx.from] });
        if (idn[1].toLowerCase() !== root.toLowerCase()) throw new Error("The public seed of this identity is not indexed yet. Try again in a moment.");
        pubSeed = idn[0];
      }
      // recompute what the key had to sign, from the calldata only
      const payload = D.launchPayload({ token: t.address as Address, name: p.name, symbol: p.symbol, uri: p.uri, quote: p.quote, flags: p.flags, fee: p.fee });
      const digest = D.messageDigest({ chainId: BigInt(cfg.chainId), registry: C.registry, consumer: C.launchpad, account: tx.from, root, leaf: Number(leaf), payload });
      const t0 = performance.now();
      const local = xmssVerify(hexToBytes(root), hexToBytes(pubSeed), Number(leaf), hexToBytes(digest), hexToBytes(sig));
      const ms = performance.now() - t0;
      const [onchain, predicted] = await Promise.all([
        publicClient.readContract({ address: C.registry, abi: registryAbi, functionName: "verify", args: [pubSeed, root, C.launchpad, tx.from, leaf, payload, sig] }),
        publicClient.readContract({ address: C.launchpad, abi: launchpadAbi, functionName: "predictToken", args: [tx.from, root, leaf, p.salt] }),
      ]);
      setRes({ local, onchain, address: predicted.toLowerCase() === t.address.toLowerCase(), bytes: (sig.length - 2) / 2, ms });
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const mark = (ok: boolean) => <span className={ok ? "ok" : "ko"}>{ok ? "Valid" : "Invalid"}</span>;
  return (
    <div className="card">
      <div className="att">
        <span className="label">Attestation</span>
        <h3>Signed by one-time key #{t.leaf}</h3>
        <div className="kvline"><span>Scheme</span><b>WOTS+ in a 256-key Merkle tree, keccak256</b></div>
        <div className="kvline"><span>Identity root</span><b><code title={t.root}>{short(t.root, 10, 8)}</code></b></div>
        <div className="kvline"><span>Creator</span><b><code>{short(t.creator)}</code></b></div>
        <div className="kvline"><span>Verified by</span><b>the registry contract, at launch</b></div>
        {res ? (
          <div className="verif">
            <div><span>Recomputed in this browser ({res.ms.toFixed(0)} ms)</span>{mark(res.local)}</div>
            <div><span>registry.verify on-chain</span>{mark(res.onchain)}</div>
            <div><span>Token address commits to this key</span>{mark(res.address)}</div>
            <div><span>Signature size</span><b className="num">{res.bytes.toLocaleString("en-US")} bytes</b></div>
          </div>
        ) : null}
        {err ? <div className="alert err">{err}</div> : null}
        <button className="btn btn-outline btn-block" type="button" disabled={busy || !live} onClick={verify}>{busy ? <><Spinner /> Verifying</> : res ? "Verify again" : "Verify in my browser"}</button>
        <span style={{ fontSize: 12.5, color: "var(--faint)" }}>Fetches the launch transaction, rebuilds the signed message from its calldata and checks the signature locally with keccak256.</span>
      </div>
    </div>
  );
}

function FeesCard({ t, onDone }: { t: TokenView; onDone: () => void }) {
  const mounted = useMounted();
  const { address } = useAccount();
  const { write } = useSend();
  const act = useAction();
  const { data: state } = useStateData();
  const wallet = useWalletData(mounted && t.flags & 2 ? address : undefined);
  const token = t.address as Address;
  const rewards = Boolean(t.flags & 2);
  const parts = feeParts(state?.revenue, rewards, t.fee / 10000);
  const waiting = useQuery({
    queryKey: ["uncollected", token],
    enabled: live,
    refetchInterval: 12000,
    queryFn: async () => {
      const r = await publicClient.simulateContract({ address: C.launchpad, abi: launchpadAbi, functionName: "collectFees", args: [token], account: "0x000000000000000000000000000000000000dEaD" });
      return { quote: r.result[0], burn: r.result[1] };
    },
  });
  const vault = wallet.data?.vault;
  const mine = vault?.tokens.find((x) => x.address.toLowerCase() === t.address.toLowerCase());
  const collect = () =>
    act.run("Collecting", async () => {
      await write({ address: C.launchpad, abi: launchpadAbi, functionName: "collectFees", args: [token] });
      await waiting.refetch();
      onDone();
      return "Fees collected and split.";
    });
  const claim = () =>
    act.run("Claiming", async () => {
      await write({ address: token, abi: tokenAbi, functionName: "claim", args: [vault!.address as Address] });
      await wallet.refetch();
      return "Rewards paid into your vault.";
    });
  const w = waiting.data;
  return (
    <div className="card">
      <div className="att">
        <span className="label">Fees on every trade</span>
        <div className="splitbar">{parts.filter((p) => p.v > 0).map((p) => <i key={p.k} style={{ flexGrow: p.v, flexBasis: 0, background: p.c }} />)}</div>
        <div className="legend">{parts.filter((p) => p.v > 0).map((p) => <div key={p.k}><span><i style={{ background: p.c }} />{p.short}</span><b>{pct(p.v)}</b></div>)}</div>
        <span style={{ fontSize: 12.5, color: "var(--faint)" }}>Split of the {pct(t.fee / 10000)} fee of a buy. On a sell the fee is taken in {t.symbol} and burned.</span>
        <div className="tiles two">
          <div><span className="label">Waiting in the pool</span><b className="num">{w ? `${fmtNum(Number(formatUnits(w.quote, t.quoteDecimals)), 5)} ${t.quoteSymbol}` : "—"}</b></div>
          <div><span className="label">To burn</span><b className="num">{w ? `${fmtNum(Number(formatUnits(w.burn, 18)))} ${t.symbol}` : "—"}</b></div>
        </div>
        {rewards ? (
          <div className="infobox">
            <b>Rewards mode.</b> {fmtNum(t.toHolders, 5)} {t.quoteSymbol} paid to quantum vaults holding {t.symbol} so far. A share is claimable only into the vault itself.
            {mounted && address ? (
              vault ? <div className="kvline" style={{ marginTop: 8 }}><span>Your vault holds {fmtNum(mine?.balance ?? 0)} {t.symbol}</span><b className="num">{fmtNum(mine?.claimable ?? 0, 6)} {t.quoteSymbol} claimable</b></div>
                : <div style={{ marginTop: 8 }}>This wallet has no quantum vault. <Link href="/#vault" style={{ textDecoration: "underline" }}>Create one</Link> and hold {t.symbol} in it to receive a share.</div>
            ) : null}
          </div>
        ) : null}
        {act.error ? <div className="alert err">{act.error}</div> : null}
        {act.done ? <div className="alert good">{act.done}</div> : null}
        {mounted && address ? (
          <div className="btnrow">
            <button className="btn btn-outline" style={{ flex: 1 }} type="button" disabled={Boolean(act.busy) || !w || (w.quote === 0n && w.burn === 0n)} onClick={collect}>{act.busy === "Collecting" ? <><Spinner /> Collecting</> : "Collect fees"}</button>
            {rewards && vault && mine && mine.claimable > 0 ? <button className="btn btn-primary" style={{ flex: 1 }} type="button" disabled={Boolean(act.busy)} onClick={claim}>{act.busy === "Claiming" ? <><Spinner /> Claiming</> : "Claim into vault"}</button> : null}
          </div>
        ) : <span style={{ fontSize: 12.5, color: "var(--muted)" }}>Anyone can collect a pool&apos;s fees; connect a wallet to do it.</span>}
      </div>
    </div>
  );
}

export default function TokenPage({ address }: { address: string }) {
  const valid = /^0x[0-9a-fA-F]{40}$/.test(address);
  const { data, isError, isLoading, refetch } = useTokenData(valid ? address : undefined);
  const now = useNow(30000);
  const t = data?.token;
  const tick = useQuery({
    queryKey: ["tick", address],
    enabled: live && Boolean(t),
    refetchInterval: 6000,
    queryFn: async () => Number(await publicClient.readContract({ address: C.launchpad, abi: launchpadAbi, functionName: "currentTick", args: [address as Address] })),
  });

  // a failed poll must not hide a token we already have
  if (!live || !valid || (!t && (isError || !isLoading))) {
    return (
      <main id="top">
        <section className="lp-head"><div className="rail"><SubNav active={null} /><h1>{!live ? "Not live yet" : "Token not found"}</h1><p className="sub">{!live ? "Token pages open once the contracts are deployed." : "This address is not a token launched on this launchpad. If you have just launched it, it appears here within a few seconds: this page refreshes by itself."}</p></div></section>
        <div className="rail lp-wrap"><div className="ledger"><div className="empty" style={{ padding: 40 }}><Link href="/launchpad" style={{ textDecoration: "underline" }}>Back to the launchpad</Link></div></div></div>
      </main>
    );
  }
  if (!t || !data) {
    return <main id="top"><section className="lp-head"><div className="rail"><SubNav active={null} /><h1>Loading…</h1></div></section><div className="rail lp-wrap" /></main>;
  }

  const usd = t.quote === ZERO ? data.nativeUsd : null;
  // live pool price when available (it also reflects trades made outside the launchpad contract)
  const livePrice = tick.data !== undefined ? Math.pow(1.0001, tick.data) * Math.pow(10, 18 - t.quoteDecimals) : t.price;
  const mcap = livePrice * 1e9;
  const down = t.change24h !== null && t.change24h < 0;
  return (
    <main id="top">
      <section className="lp-head">
        <div className="rail">
          <SubNav active={null} />
          <div className="th">
            <div className="th-l">
              <Avatar className="th-logo" symbol={t.symbol} image={t.image} address={t.address} />
              <div className="th-id">
                <div className="th-title"><h1>${t.symbol}</h1><span className="th-name">{t.name}</span><span className="pill" style={{ background: "rgba(244,255,252,.12)", color: "var(--text)" }}>{t.quoteSymbol}</span></div>
                <div className="th-meta"><Tags flags={t.flags} graduated={t.graduated} /><span>· Launched {now ? ago(t.ts, now) : ""}</span><span>· {pct(t.fee / 10000)} pool fee</span></div>
              </div>
            </div>
            <div className="th-mcap">
              <span className="label" style={{ color: "rgba(244,255,252,.72)" }}>Market cap</span>
              <b className="num">{money(mcap, t, usd)}</b>
              <span className={`chg ${down ? "down" : "up"}`}>{fmtPct(t.change24h)} <i style={{ fontStyle: "normal", opacity: 0.7 }}>24h</i></span>
            </div>
          </div>
          {t.description ? <p className="th-desc">{t.description}</p> : null}
          <div className="th-links">
            <span className="addr-chip">CA {short(t.address)} <CopyButton value={t.address} label="Copy token address" /></span>
            <span className="addr-chip">Creator {short(t.creator)} <CopyButton value={t.creator} label="Copy creator address" /></span>
            {t.website ? <a className="addr-chip link" href={t.website} target="_blank" rel="noopener noreferrer nofollow ugc">Website ↗</a> : null}
            {t.x ? <a className="addr-chip link" href={t.x} target="_blank" rel="noopener noreferrer nofollow ugc">X ↗</a> : null}
            {explorerAddress(t.address) ? <a className="addr-chip link" href={explorerAddress(t.address)} target="_blank" rel="noopener noreferrer">Explorer ↗</a> : null}
          </div>
        </div>
      </section>
      <div className="rail lp-wrap" style={{ gap: 12 }}>
        <div className="kpis">
          <div className="kpi"><span className="label">Trades</span><b className="num">{t.trades.toLocaleString("en-US")}</b><span>{money(t.volume, t, usd)} volume</span></div>
          <div className="kpi"><span className="label">Fees collected</span><b className="num">{fmtNum(t.fees, 4)} {t.quoteSymbol}</b><span>{usd ? `${fmtUsd(t.fees * usd)} · ` : ""}from the pool so far</span></div>
          {t.flags & 2 ? (
            <div className="kpi"><span className="label">Paid to vaults</span><b className="num">{fmtNum(t.toHolders, 4)} {t.quoteSymbol}</b><span>{fmtNum(t.burned)} {t.symbol} burned</span></div>
          ) : (
            <div className="kpi"><span className="label">Burned</span><b className="num">{fmtNum(t.burned)}</b><span>{t.symbol} from token-side fees</span></div>
          )}
          <div className="kpi">
            <span className="label">{t.graduated ? "Curve" : "Curve progress"}</span>
            <b className="num">{t.graduated ? "Graduated" : `${(t.progress * 100).toFixed(1)}%`}</b>
            {t.graduated ? <span>price above the end of the curve</span> : <span style={{ display: "grid", gap: 6 }}><span className="progress-bar" style={{ height: 6 }}><i style={{ width: `${Math.max(1, t.progress * 100)}%` }} /></span></span>}
          </div>
        </div>
        <div className="tp-grid">
          <div className="tp-col">
            <div className="card">
              <div className="chart-head"><div><span className="label">Market cap · from trades</span><b className="num">{money(mcap, t, usd)}</b></div><span className="tag">{data.chart.length - 1} trade point{data.chart.length === 2 ? "" : "s"}</span></div>
              <Chart detail={data} mcapNow={mcap} />
              <div className="chart-foot">Drawn from every swap of the pool, whichever router sent it. The line holds between trades.</div>
            </div>
            <div className="ledger" style={{ paddingTop: 0 }}>
              <div className="ledger-head"><h2 style={{ fontSize: 18 }}>Trades</h2><span className="label">{t.trades} total</span></div>
              <div className="table-scroll" style={{ maxHeight: 420, overflowY: "auto" }}>
                <table style={{ minWidth: 560 }}>
                  <thead><tr><th>Time</th><th>Type</th><th>MCap</th><th>{t.quoteSymbol}</th><th>{t.symbol}</th><th className="r">Trader</th></tr></thead>
                  <tbody>
                    {data.trades.length ? data.trades.map((x, i) => (
                      <tr key={x.tx + i}>
                        <td>{now ? ago(x.ts, now) : ""}</td>
                        <td><span className={`side ${x.buy ? "buy" : "sell"}`}>{x.buy ? "BUY" : "SELL"}</span></td>
                        <td className="num">{money(x.mcap, t, usd)}</td>
                        <td className="num">{fmtNum(x.quote, 4)}</td>
                        <td className="num">{fmtNum(x.amount)}</td>
                        <td className="r mono">{explorerTx(x.tx) ? <a href={explorerTx(x.tx)} target="_blank" rel="noopener noreferrer">{short(x.trader)}</a> : short(x.trader)}</td>
                      </tr>
                    )) : <tr><td className="empty-row" colSpan={6}>No trade yet.</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
          <div className="tp-col">
            <TradePanel t={t} onDone={() => { void refetch(); void tick.refetch(); }} />
            <Attestation detail={data} />
            <FeesCard t={t} onDone={() => void refetch()} />
          </div>
        </div>
      </div>
    </main>
  );
}
