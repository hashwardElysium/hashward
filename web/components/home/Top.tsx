"use client";
import { useMemo } from "react";
import Link from "next/link";
import { cfg, live as isLive } from "@/lib/config";
import { fmtNum, fmtPct, fmtUsd, fmtValue, short } from "@/lib/format";
import { useStateData } from "@/lib/hooks";
import { Avatar, CopyButton, Tags } from "../ui";
import LaunchDemo from "./LaunchDemo";
import Orbit from "./Orbit";

const mc = (t: { mcapUsd: number | null; mcap: number; quoteSymbol: string }) => (t.mcapUsd !== null ? fmtUsd(t.mcapUsd) : `${fmtNum(t.mcap)} ${t.quoteSymbol}`);
export { mc as fmtMcap };

export function Hero() {
  const { data } = useStateData();
  const live = isLive;
  return (
    <section className="hero">
      <div className="rail" style={{ position: "relative", zIndex: 1 }}>
        <div className="hero-grid">
          <div>
            <h1>Launch coins that<br />survive <span className="stroke">Q&#8209;day.</span></h1>
            <p className="sub">
              Every token launched here is signed by a one-time hash-based key from its creator&apos;s post-quantum identity. The signature is
              verified on-chain and the key is burned in the same transaction.
            </p>
            <div className="cta">
              <Link className="btn btn-primary" href="/launchpad/launch">Launch a token <span aria-hidden="true">→</span></Link>
              <a className="btn btn-glass" href="#how">How it works</a>
            </div>
          </div>
          <Orbit tokens={data?.tokens ?? []} count={data?.stats.tokens ?? 0} live={live} />
        </div>
        <div className="ca-row">
          <div className="ca">
            <span className="ca-k">CA:</span>
            <span className="ca-v">{cfg.token ?? "Published at launch"}</span>
            {cfg.token ? <CopyButton value={cfg.token} label="Copy token address" /> : <span style={{ width: 8 }} />}
          </div>
        </div>
        <div className="dash-stage">
          <LaunchDemo />
        </div>
      </div>
    </section>
  );
}

export function Ticker() {
  const { data } = useStateData();
  const items = useMemo(() => {
    const facts: { k: string; b: string; t: string }[] = [
      { k: "f1", b: "WOTS+", t: "256 one-time keys per identity" },
      { k: "f2", b: "VERIFIED ON-CHAIN", t: "one key, one signature, then burned" },
      { k: "f3", b: "UNISWAP V4", t: "pool fee set at launch · liquidity locked" },
    ];
    if (isLive && data) {
      facts.push({ k: "f4", b: "BURN", t: `${fmtNum(data.stats.burnedTokens)} tokens burned from fees` });
      facts.push({ k: "f5", b: "IDENTITIES", t: `${data.stats.identities} registered` });
    }
    const toks = (data?.tokens ?? []).slice(0, 8);
    const base = [
      ...toks.map((t) => ({ k: t.address, node: (<><Avatar symbol={t.symbol} image={t.image} address={t.address} /><b>{t.symbol}</b><span>MC {mc(t)}</span><span className={`chg ${t.change24h !== null && t.change24h < 0 ? "down" : "up"}`}>{fmtPct(t.change24h)}</span></>) })),
      ...facts.map((f) => ({ k: f.k, node: (<><b>{f.b}</b><span>{f.t}</span></>) })),
    ];
    let row = base;
    while (row.length < 12) row = [...row, ...base];
    return [...row, ...row];
  }, [data]);
  return (
    <div className="ticker" aria-label="Latest tokens and protocol facts">
      <div className="ticker-track">
        {items.map((it, i) => (
          <span className="ticker-item" key={`${it.k}-${i}`} aria-hidden={i >= items.length / 2}>{it.node}</span>
        ))}
      </div>
    </div>
  );
}

export function Metrics() {
  const { data } = useStateData();
  const live = isLive;
  const s = data?.stats;
  const v = (x: string) => (live && s ? x : "—");
  return (
    <section className="sec sec-center">
      <div className="rail">
        <span className="eyebrow">/ Protocol metrics /</span>
        <h2>Protocol metrics.<br /><span>Read from the launchpad, the registry and the vault factory.</span></h2>
        <div className="metrics">
          <div className="metric"><b className="num">{v(String(s?.tokens ?? 0))}</b><span className="label">Tokens launched</span><p>Each one is a Uniswap v4 pool with locked liquidity and a fixed supply of 1 billion.</p></div>
          <div className="metric"><b className="num">{v(String(s?.identities ?? 0))}</b><span className="label">Identities registered</span><p>Wallets bound on-chain to a tree of 256 one-time hash-based keys.</p></div>
          <div className="metric"><b className="num">{v(fmtValue(s?.fees ?? 0, data?.nativeUsd ?? null))}</b><span className="label">Fees collected</span><p>{cfg.nativeSymbol} side of the pool fees, collected so far. The token side is burned.</p></div>
          <div className="metric"><b className="num">{v(String(s?.vaults ?? 0))}</b><span className="label">Quantum vaults</span><p>Personal vaults that only release funds with a hash-based signature.</p></div>
        </div>
        <div className="center-cta"><a className="btn btn-outline" href="#launches">View launches <span aria-hidden="true">→</span></a></div>
      </div>
    </section>
  );
}

export function LatestTokens() {
  const { data } = useStateData();
  const toks = (data?.tokens ?? []).slice(0, 7);
  return (
    <section className="sec tight" id="tokens">
      <div className="rail">
        <div className="sec-left">
          <div><h2>Latest tokens</h2><p>Every token below was signed by a one-time key of its creator&apos;s identity. Market caps come from the pool price.</p></div>
        </div>
        <div className="tokens">
          {toks.map((t) => (
            <Link key={t.address} className="tcard" href={`/launchpad/t/${t.address}`}>
              <div className="top">
                <Avatar className="lg" symbol={t.symbol} image={t.image} address={t.address} />
                <div><b>{t.symbol}</b><span>{t.name} · {short(t.creator)}</span></div>
              </div>
              <div className="meta"><Tags flags={t.flags} graduated={t.graduated} /></div>
              <div className="bottom">
                <div>
                  <span className="label">Market cap</span>
                  <div><span className="price num">{mc(t)}</span><span className={`ch ${t.change24h !== null && t.change24h < 0 ? "down" : "up"}`}>{fmtPct(t.change24h)}</span></div>
                </div>
                <span className="go">View token →</span>
              </div>
            </Link>
          ))}
          <Link className="tcard more" href="/launchpad/launch">
            <div><b>{toks.length ? "Launch yours" : !isLive ? "Not live yet" : "No token yet"}</b></div>
            <p>{!isLive ? "Tokens appear here once the contracts are deployed." : "Derive an identity, sign the token with a one-time key, and it trades from the first block."}</p>
            <div className="bottom" style={{ borderTopStyle: "dashed" }}><span /><span className="go">Launch a token →</span></div>
          </Link>
        </div>
        {toks.length ? <p className="note">Market cap = pool price × 1,000,000,000{data?.nativeUsd ? ` × ${cfg.nativeSymbol}/USD` : ""}. 24 h change is measured from the trades made through the launchpad.</p> : null}
      </div>
    </section>
  );
}
