"use client";
import { useEffect, useRef, useState } from "react";
import { cfg } from "@/lib/config";
import { LogoMark } from "../ui";
import s from "./LaunchDemo.module.css";

// Démo 100 % locale : aucun wallet, aucun appel réseau, aucune donnée de marché.
// Elle rejoue les états « signé → vérifié → clé utilisée » d'un lancement fictif.
const TOKEN = { name: "Lattice Fox", ticker: "LFOX" };
const KEY = 11; // case de la grille qui signe
const CELLS = 32;
// phase : 0 repos · 1 token affiché · 2 clé allumée · 3 trait en route · 4-6 symbole en trois temps · 7 résultat
const STEPS: [number, number][] = [[1, 0], [2, 700], [3, 1250], [4, 2050], [5, 2450], [6, 2850], [7, 3600]];
const DONE = 7;

export default function LaunchDemo() {
  const [phase, setPhase] = useState(0);
  const [ticker, setTicker] = useState(TOKEN.ticker);
  const [editing, setEditing] = useState(false);
  const timers = useRef<number[]>([]);
  const input = useRef<HTMLInputElement>(null);

  const clear = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
  };
  useEffect(() => clear, []);
  useEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);

  const play = () => {
    clear();
    setTicker(TOKEN.ticker);
    setEditing(false);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return setPhase(DONE);
    setPhase(0);
    // un tour de boucle à vide pour que les animations CSS repartent de zéro
    timers.current = STEPS.map(([p, at]) => window.setTimeout(() => setPhase(p), at + 40));
  };

  const done = phase === DONE;
  const playing = phase > 0 && !done;
  const shown = ticker.trim().toUpperCase();
  const mismatch = done && shown !== TOKEN.ticker;
  const keyState = done ? "Used" : phase >= 2 ? "Signing" : "Unused";
  const logoStep = Math.max(0, Math.min(3, phase - 3));

  return (
    <div className="dash" aria-label="Signed launch demo">
      <div className="dash-top">
        <span className="brand"><LogoMark size={20} />{cfg.brand}</span>
        <span className="tag">Simulation · No wallet required</span>
      </div>
      <div className={s.body}>
        <div className={s.head}>
          <h2 className={s.title}>See a signed launch in action</h2>
          <p className={s.sub}>A one-time key signs the launch details. The proof is checked, then the key is marked as used.</p>
        </div>

        <div className={s.stage} data-phase={phase}>
          <div className={`${s.card} ${phase >= 1 ? s.on : ""}`}>
            <span className="label">Sample token</span>
            <div className={s.token}>
              <span className={s.avatar} aria-hidden="true">
                <svg viewBox="0 0 48 48" width="48" height="48">
                  <rect width="48" height="48" rx="10" fill="var(--panel-up)" />
                  <path d="M10 12 20 22h8l10-10v16L24 40 10 28Z" fill="none" stroke="var(--mint)" strokeWidth="2.5" strokeLinejoin="round" />
                  <path d="M19 28h3M26 28h3" stroke="var(--mint)" strokeWidth="2.5" strokeLinecap="round" />
                </svg>
              </span>
              <div className={s.names}>
                <b>{phase >= 1 ? TOKEN.name : "Token name"}</b>
                {editing ? (
                  <input
                    ref={input}
                    className={s.input}
                    aria-label="Sample ticker"
                    value={ticker}
                    maxLength={8}
                    spellCheck={false}
                    onChange={(e) => setTicker(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
                    onKeyDown={(e) => (e.key === "Enter" || e.key === "Escape") && setEditing(false)}
                  />
                ) : (
                  <span className={s.ticker}>${phase >= 1 ? shown || "—" : "TICKER"}</span>
                )}
              </div>
            </div>
            <div className={s.keys}>
              <div className={s.keysHead}>
                <span className="label">One-time keys</span>
                <span className={`${s.keyState} ${done ? s.used : phase >= 2 ? s.signing : ""}`}>Key #{KEY} · {keyState}</span>
              </div>
              <div className={s.grid} aria-hidden="true">
                {Array.from({ length: CELLS }, (_, i) => (
                  <i key={i} className={i === KEY ? (done ? s.cellUsed : phase >= 2 ? s.cellLit : "") : ""} />
                ))}
              </div>
            </div>
          </div>

          <div className={s.mid} aria-hidden="true">
            <span className={`${s.track} ${phase === 3 ? s.run : ""} ${phase >= 4 ? s.lit : ""}`} />
            <span className={`${s.logo} ${s[`step${logoStep}`]} ${mismatch ? s.bad : ""}`}>
              <span className={s.ghost}><LogoMark size={56} /></span>
              <span className={s.fill}><LogoMark size={56} /></span>
            </span>
            <span className={`${s.track} ${done ? (mismatch ? s.litBad : s.lit) : ""}`} />
          </div>

          <div className={`${s.card} ${s.result} ${done ? (mismatch ? s.bad : s.ok) : ""}`} role="status" aria-live="polite">
            <span className="label">Result</span>
            {!done ? (
              <>
                <b className={s.verdict}>{playing ? "Checking the launch proof…" : "No launch yet"}</b>
                <p className={s.note}>{playing ? "The signature is compared with the launch details." : "Play the demo to see a launch being signed and checked."}</p>
              </>
            ) : mismatch ? (
              <>
                <b className={s.verdict}>Signature mismatch</b>
                <p className={s.note}>The proof was signed for ${TOKEN.ticker}. It does not cover ${shown || "an empty ticker"}.</p>
              </>
            ) : (
              <>
                <b className={s.verdict}>Launch proof verified</b>
                <p className={s.note}>The signature matches the name and ticker of this launch.</p>
              </>
            )}
            <dl className={s.rows}>
              <div><dt>Signed ticker</dt><dd>{done ? `$${TOKEN.ticker}` : "—"}</dd></div>
              <div><dt>Key #{KEY}</dt><dd>{keyState}</dd></div>
            </dl>
          </div>
        </div>

        <div className={s.actions}>
          {done ? (
            <>
              <button type="button" className="btn btn-outline" onClick={() => setEditing((v) => !v)} aria-pressed={editing}>
                {editing ? "Done editing" : "Edit ticker"}
              </button>
              <button type="button" className="btn btn-primary" onClick={play}>Replay</button>
            </>
          ) : (
            <button type="button" className="btn btn-primary" onClick={play} disabled={playing}>Play launch demo</button>
          )}
        </div>
      </div>
    </div>
  );
}
