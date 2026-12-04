"use client";
import Link from "next/link";
import { cfg, live as isLive } from "@/lib/config";
import { ago, fmtNum, fmtPct, fmtValue, short } from "@/lib/format";
import { useNow, useStateData } from "@/lib/hooks";
import { fmtMcap } from "../home/Top";
import { Avatar, LogoMark, Spark, Tags } from "../ui";
import SubNav from "./SubNav";

export default function Explore() {
  const { data } = useStateData();
  const now = useNow(30000);
  const live = isLive;
  const rev = data?.revenue;
  const usd = data?.nativeUsd ?? null;
  const tokens = data?.tokens ?? [];
  const fees = data?.feeEvents ?? [];
  const bars = [...fees].reverse().filter((f) => f.native).slice(-16);
  const max = Math.max(...bars.map((b) => b.fees), 0);
  const ranked = [...tokens].sort((a, b) => b.fees - a.fees || b.volume - a.volume);
  const v = (x: string) => (live && rev ? x : "—");
  return (
    <main id="top">
      <section className="lp-hero">
        <span className="arc" style={{ width: 620, height: 620, right: -260, top: -220 }} aria-hidden="true" />
        <span className="arc" style={{ width: 460, height: 460, left: -220, top: 260 }} aria-hidden="true" />
        <div className="rail">
          <SubNav active="explore" />
          <h1>Launch a token that <span>outlives the curve.</span></h1>
          <p className="sub">Each launch is signed by a one-time hash-based key and verified on-chain. The pool is live from the first block and its liquidity stays locked.</p>
          <div className="cta">
            <Link className="btn btn-primary" href="/launchpad/launch">Launch a token</Link>
            <a className="btn btn-glass" href="#tokens">Explore tokens</a>
          </div>
          <div className="dash" aria-label="Revenue dashboard">
            <div className="dash-top">
              <span className="brand"><LogoMark size={20} />{cfg.brand} revenue</span>
              {live ? <span className="tag live">Live</span> : <span className="tag">Not live yet</span>}
            </div>
            <div className="dash-body">
              <div className="big-stat">
                <span className="label">Revenue distributed by the router</span>
                <b className="num">{v(fmtValue(rev?.totalDistributed ?? 0, usd))}</b>
                <span className="under">{live && rev ? `${fmtNum(rev.totalDistributed, 4)} ${cfg.nativeSymbol} split so far · ${fmtNum(rev.pending, 4)} ${cfg.nativeSymbol} waiting to be distributed` : "Read from the revenue contract once it is deployed."}</span>
              </div>
              <div className="split three">
                <div><span className="label">Burned by buybacks</span><b className="num">{v(fmtNum(rev?.totalBurned ?? 0))}</b></div>
                <div><span className="label">Buyback reserve</span><b className="num">{v(`${fmtNum(rev?.buybackReserve ?? 0, 4)} ${cfg.nativeSymbol}`)}</b></div>
                <div><span className="label">Tokens launched</span><b className="num">{live && data ? data.stats.tokens : "—"}</b></div>
              </div>
              <div>
                <div className="bars-head"><span className="label">{cfg.nativeSymbol} collected per fee collection</span><b className="num">{bars.length} collection{bars.length === 1 ? "" : "s"}</b></div>
                <div className="bars">
                  {bars.length ? bars.map((b, i) => <i key={b.tx + i} title={`${fmtNum(b.fees, 6)} ${cfg.nativeSymbol} · ${b.symbol}`} style={{ height: `${Math.max(5, max ? (b.fees / max) * 100 : 5)}%` }} />) : Array.from({ length: 16 }, (_, i) => <i key={i} className="zero" style={{ height: "5%" }} />)}
                </div>
              </div>
              <div className="dash-row">
                <div className="panel">
                  <div className="panel-head"><b>Latest fee collections</b><span className="label">{fees[0] && now ? ago(fees[0].ts, now) : ""}</span></div>
                  {fees.length ? (
                    <div className="rows">
                      {fees.slice(0, 4).map((f, i) => (
                        <Link key={f.tx + i} href={`/launchpad/t/${f.token}`}>
                          <span className="l"><Avatar className="sm" symbol={f.symbol} image={f.image} address={f.token} />{fmtNum(f.fees, 5)} {f.native ? cfg.nativeSymbol : ""} <span className="faint" style={{ fontWeight: 400 }}>{f.symbol}</span></span>
                          <span className="r">{fmtNum(f.burned)} burned · {now ? ago(f.ts, now) : ""}</span>
                        </Link>
                      ))}
                    </div>
                  ) : <div className="empty">{live ? "No fees collected yet. Anyone can collect a pool's fees from its token page." : "Not live yet."}</div>}
                </div>
                <div className="inv">
                  <div className="panel-head"><b>Top fee-paying tokens</b><span className="label">collected</span></div>
                  {ranked.filter((t) => t.fees > 0).length ? (
                    <div className="rows">
                      {ranked.filter((t) => t.fees > 0).slice(0, 4).map((t, i) => (
                        <Link key={t.address} href={`/launchpad/t/${t.address}`} style={{ borderColor: "rgba(2,9,8,.14)" }}>
                          <span className="l"><span className="num" style={{ width: 14, opacity: 0.6 }}>{i + 1}</span><Avatar className="sm" symbol={t.symbol} image={t.image} address={t.address} />${t.symbol}</span>
                          <b className="num">{fmtNum(t.fees, 4)} {t.quoteSymbol}</b>
                        </Link>
                      ))}
                    </div>
                  ) : <div className="empty" style={{ color: "rgba(2,9,8,.6)" }}>{live ? "Nothing collected yet." : "Not live yet."}</div>}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
      <div className="rail" style={{ paddingTop: 40, paddingBottom: 96, display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 22 }}>
        <div className="steps4">
          <div><span className="stepn">1</span><h3>Derive your identity</h3><p>One wallet signature becomes 256 one-time keys in your browser. Register the tree once.</p></div>
          <div><span className="stepn">2</span><h3>Pick the terms</h3><p>Name, image, pair asset, and a mode: Standard or Quantum, with optional Rewards and Sealed launch.</p></div>
          <div><span className="stepn">3</span><h3>Sign and launch</h3><p>A one-time key signs the token. The contract verifies it, burns the key and opens the Uniswap v4 pool.</p></div>
          <div><span className="stepn">4</span><h3>Fees are split</h3><p>Token-side fees are burned. {cfg.nativeSymbol} fees go to the revenue contract, half to vault holders in rewards mode.</p></div>
        </div>
        <div className="grid-head" id="tokens" style={{ scrollMarginTop: 92 }}>
          <div><span className="eyebrow">Launched on the pad</span><h2>Tokens</h2></div>
          <Link className="btn btn-outline btn-sm" href="/launchpad/launch">+ Launch</Link>
        </div>
        {tokens.length ? (
          <div className="tgrid">
            {tokens.map((t) => (
              <Link key={t.address} className="gcard" href={`/launchpad/t/${t.address}`}>
                <div className="top">
                  <Avatar className="xl" symbol={t.symbol} image={t.image} address={t.address} />
                  <div className="id">
                    <div className="nm"><b>{t.name}</b><span>{t.symbol}</span></div>
                    <div className="mt"><span className="c">{short(t.creator)}</span><span>{t.quoteSymbol}</span><span>{now ? ago(t.ts, now).replace(" ago", "") : ""}</span></div>
                  </div>
                </div>
                <div className="sparkbox"><Spark data={t.spark} down={t.change24h !== null && t.change24h < 0} /></div>
                <div className="bottom">
                  <div><small>Market cap <span className={t.change24h !== null && t.change24h < 0 ? "down" : "up"} style={{ fontWeight: 600 }}>{fmtPct(t.change24h)}</span></small><b className="num">{fmtMcap(t)}</b></div>
                  <div className="tags"><Tags flags={t.flags} graduated={t.graduated} /></div>
                </div>
              </Link>
            ))}
          </div>
        ) : (
          <div className="ledger"><div className="empty" style={{ padding: 40 }}>{live === false ? "Not live yet. Tokens appear here once the contracts are deployed." : data ? "No token launched yet." : "Loading…"}</div></div>
        )}
        <div className="grid-head"><div><span className="eyebrow">Fees</span><h2>Which tokens pay the most fees</h2></div></div>
        <div className="ledger" style={{ paddingTop: 0 }}>
          <div className="table-scroll">
            <table>
              <thead><tr><th>#</th><th>Token</th><th>Fees collected</th><th>Paid to vaults</th><th>Trades</th><th>Mode</th></tr></thead>
              <tbody>
                {ranked.length ? ranked.slice(0, 25).map((t, i) => (
                  <tr key={t.address}>
                    <td className="num">{i + 1}</td>
                    <td><Link className="tok" href={`/launchpad/t/${t.address}`}><Avatar symbol={t.symbol} image={t.image} address={t.address} />${t.symbol}</Link></td>
                    <td className="num"><b>{fmtNum(t.fees, 4)} {t.quoteSymbol}</b>{t.feesUsd ? ` · ${fmtValue(t.fees, usd)}` : ""}</td>
                    <td className="num">{t.flags & 2 ? `${fmtNum(t.toHolders, 4)} ${t.quoteSymbol}` : "—"}</td>
                    <td className="num">{t.trades}</td>
                    <td><span className="tags"><Tags flags={t.flags} graduated={t.graduated} /></span></td>
                  </tr>
                )) : <tr><td className="empty-row" colSpan={6}>{live === false ? "Not live yet." : "No token yet."}</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </main>
  );
}
