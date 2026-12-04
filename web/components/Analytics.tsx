"use client";
import Link from "next/link";
import { cfg, explorerAddress, live as isLive } from "@/lib/config";
import { fmtNum, fmtValue } from "@/lib/format";
import { useStateData } from "@/lib/hooks";
import { Avatar, CopyButton, Tags } from "./ui";
import { fmtMcap } from "./home/Top";

export default function Analytics() {
  const { data } = useStateData();
  const live = isLive;
  const s = data?.stats;
  const usd = data?.nativeUsd ?? null;
  const v = (x: string) => (live && s ? x : "—");
  const tokens = data?.tokens ?? [];
  const totalSupply = tokens.length * 1e9;
  const burnPct = totalSupply ? ((s?.burnedTokens ?? 0) / totalSupply) * 100 : 0;
  const contracts: [string, string | undefined][] = [
    ["Launchpad", cfg.launchpad], ["Identity registry", cfg.registry], ["Vault factory", cfg.vaultFactory], ["Quantum pool", cfg.pool], ["Revenue router", cfg.revenue],
  ];
  return (
    <main id="top">
      <section className="page-hero">
        <div className="rail">
          <span className="eyebrow">{cfg.brand} · on-chain data</span>
          <h1>Analytics</h1>
          <p>Everything the launchpad has done since deployment: tokens, trades, fees, identities and vaults, read from the contracts&apos; events.</p>
        </div>
      </section>
      <div className="rail page-wrap">
        {live === false ? <div className="alert">Not live yet. The contracts are not deployed on {cfg.chainName}; figures appear here once they are.</div> : null}
        {data?.error ? <div className="alert warn">The indexer could not reach the chain on its last pass; figures may be a little behind.</div> : null}
        <div className="kpis">
          <div className="kpi inv"><span className="label">Fees collected</span><b className="num">{v(fmtValue(s?.fees ?? 0, usd))}</b><span>{v(`${fmtNum(s?.fees ?? 0, 4)} ${cfg.nativeSymbol}`)} from the pools</span></div>
          <div className="kpi"><span className="label">Total volume</span><b className="num">{v(fmtValue(s?.volume ?? 0, usd))}</b><span>{v(`${fmtNum(s?.volume ?? 0)} ${cfg.nativeSymbol}`)} through the launchpad</span></div>
          <div className="kpi"><span className="label">Trades</span><b className="num">{v((s?.trades ?? 0).toLocaleString("en-US"))}</b><span>buys and sells since deployment</span></div>
          <div className="kpi"><span className="label">Tokens launched</span><b className="num">{v(String(s?.tokens ?? 0))}</b><span>{v(`${s?.sealed ?? 0} sealed announcement${s?.sealed === 1 ? "" : "s"}`)}</span></div>
          <div className="kpi"><span className="label">Graduated</span><b className="num">{v(String(s?.graduated ?? 0))}</b><span>price above the end of the curve</span></div>
          <div className="kpi"><span className="label">Identities</span><b className="num">{v(String(s?.identities ?? 0))}</b><span>wallets with a registered key tree</span></div>
          <div className="kpi"><span className="label">Quantum vaults</span><b className="num">{v(String(s?.vaults ?? 0))}</b><span>created through the factory</span></div>
          <div className="kpi"><span className="label">Paid to vault holders</span><b className="num">{v(fmtValue(s?.toHolders ?? 0, usd))}</b><span>fee share of rewards-mode tokens</span></div>
        </div>
        <section className="burn" aria-label="Tokens burned">
          <div>
            <span className="label">Tokens burned</span>
            <b className="num">{v(fmtNum(s?.burnedTokens ?? 0))}</b>
            <div className="sub">token-side fees sent to the dead address</div>
          </div>
          <div>
            <div className="burn-bar" title="share of all launched supply burned"><i style={{ width: `${Math.min(100, burnPct)}%` }} /></div>
            <div className="burn-scale"><span>0</span><span>of the {fmtNum(totalSupply, 0)} tokens ever launched</span><span>100%</span></div>
          </div>
          <div className="val">
            <b className="num" style={{ fontSize: 22 }}>{v(`${burnPct.toFixed(burnPct < 0.1 ? 4 : 2)}%`)}</b>
            <div className="sub">{data?.revenue ? `${fmtNum(data.revenue.totalBurned)} platform tokens bought back and burned` : " "}</div>
          </div>
        </section>
        <section className="ledger" aria-labelledby="allH">
          <div className="ledger-head"><div><h2 id="allH">Every token launched</h2><p>Volume and fees count trades made through the launchpad contract. Fees are those already collected from the pool.</p></div></div>
          <div className="table-scroll">
            <table style={{ minWidth: 860 }}>
              <thead><tr><th>Token</th><th>Status</th><th className="r">Market cap</th><th className="r">Volume</th><th className="r">Trades</th><th className="r">Fees</th><th className="r">Paid to vaults</th><th className="r">Burned</th></tr></thead>
              <tbody>
                {tokens.length ? tokens.map((t) => (
                  <tr key={t.address}>
                    <td><Link className="tok" href={`/launchpad/t/${t.address}`}><Avatar symbol={t.symbol} image={t.image} address={t.address} />{t.symbol}<span className="faint" style={{ fontWeight: 400 }}>{t.name}</span></Link></td>
                    <td><span className="tags"><Tags flags={t.flags} graduated={t.graduated} /></span></td>
                    <td className="r num"><b>{fmtMcap(t)}</b></td>
                    <td className="r num">{fmtNum(t.volume)} {t.quoteSymbol}</td>
                    <td className="r num">{t.trades}</td>
                    <td className="r num">{fmtNum(t.fees, 4)} {t.quoteSymbol}</td>
                    <td className="r num">{t.flags & 2 ? `${fmtNum(t.toHolders, 4)} ${t.quoteSymbol}` : "—"}</td>
                    <td className="r num">{fmtNum(t.burned)}</td>
                  </tr>
                )) : <tr><td className="empty-row" colSpan={8}>{live === false ? "Not live yet." : data ? "No token launched yet." : "Loading…"}</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
        <section className="ledger" aria-labelledby="ctH">
          <div className="ledger-head"><div><h2 id="ctH">Contracts</h2><p>Everything above can be checked against these addresses on {cfg.chainName}.</p></div></div>
          <div className="contracts">
            {contracts.map(([k, a]) => (
              <div key={k}>
                <span>{k}</span>
                {a ? (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 8, color: "var(--text)" }}>
                    {explorerAddress(a) ? <a href={explorerAddress(a)} target="_blank" rel="noopener noreferrer"><code>{a}</code></a> : <code>{a}</code>}
                    <CopyButton value={a} />
                  </span>
                ) : <span>Not live yet</span>}
              </div>
            ))}
          </div>
          <p className="note" style={{ margin: "10px 0 8px" }}>
            Data: this site&apos;s own indexer over the contracts&apos; events{isLive && data ? ` (block ${data.indexedBlock.toLocaleString("en-US")})` : ""}{usd ? `; ${cfg.nativeSymbol}/USD from Hyperliquid mid prices` : ""}.
          </p>
        </section>
      </div>
    </main>
  );
}
