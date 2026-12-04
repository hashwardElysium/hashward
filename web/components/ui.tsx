"use client";
import { useState } from "react";

export function LogoMark({ size = 28 }: { size?: number }) {
  // Logo fourni par l'user : carré plein, barres découpées (transparentes).
  return (
    <svg width={size} height={size} viewBox="0 0 610 610" aria-hidden="true">
      <mask id="logo-mark-cut">
        <rect width="610" height="610" fill="#fff" />
        <g fill="#000"><rect x="156" y="38" width="71" height="193"/><rect x="156" y="269" width="71" height="341"/><rect x="383" y="38" width="71" height="572"/><rect x="0" y="158" width="572" height="73"/><rect x="0" y="385" width="345" height="71"/><rect x="454" y="385" width="118" height="71"/></g>
      </mask>
      <rect width="610" height="610" fill="currentColor" mask="url(#logo-mark-cut)" />
    </svg>
  );
}

export const IconX = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" /></svg>
);
export const IconArrow = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4" /></svg>
);
export const IconMenu = () => (
  <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M3 5h12M3 9h12M3 13h12" /></svg>
);
export const IconImage = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3" /><circle cx="9" cy="9" r="1.8" /><path d="m21 15-4.5-4.5L6 21" /></svg>
);

export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      className={`copy${ok ? " ok" : ""}`}
      aria-label={label}
      title={label}
      onClick={async (e) => {
        e.preventDefault();
        try {
          await navigator.clipboard.writeText(value);
          setOk(true);
          setTimeout(() => setOk(false), 1400);
        } catch {}
      }}
    >
      {ok ? (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m3 8.5 3.2 3.2L13 5" /></svg>
      ) : (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="1.6" /><path d="M10.5 5.5v-1.4A1.6 1.6 0 0 0 8.9 2.5H4.1a1.6 1.6 0 0 0-1.6 1.6v4.8a1.6 1.6 0 0 0 1.6 1.6h1.4" /></svg>
      )}
    </button>
  );
}

const SHADES = ["#51e89b", "#36c47e", "#7ff0b6", "#b5f7d4", "#2aa56a", "#d9b36c"];

/** Token avatar: an image from our own /u/ folder, otherwise the first letters of the symbol. */
export function Avatar({ symbol, image, address, className = "" }: { symbol: string; image?: string | null; address?: string; className?: string }) {
  const own = image && /^\/u\/[0-9a-f]{64}\.(png|jpg|webp|gif)$/.test(image) ? image : null;
  const shade = SHADES[address ? parseInt(address.slice(2, 6), 16) % SHADES.length : 0];
  return (
    <span className={`avatar ${className}`} style={own ? undefined : { background: shade }} aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {own ? <img src={own} alt="" loading="lazy" /> : symbol.replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase() || "?"}
    </span>
  );
}

export function Tags({ flags, graduated }: { flags: number; graduated?: boolean }) {
  return (
    <>
      <span className={`pill${flags & 1 ? " q" : ""}`}>{flags & 1 ? "Quantum" : "Standard"}</span>
      {flags & 2 ? <span className="pill">Rewards</span> : null}
      {flags & 4 ? <span className="pill">Sealed</span> : null}
      {graduated ? <span className="pill g">Graduated</span> : null}
    </>
  );
}

/** Small area sparkline. */
export function Spark({ data, down }: { data: number[]; down?: boolean }) {
  const w = 240;
  const h = 62;
  const pts = data.length > 1 ? data : [data[0] ?? 0, data[0] ?? 0];
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min || 1;
  const xy = pts.map((v, i) => [(i / (pts.length - 1)) * w, max === min ? h - 6 : h - 5 - ((v - min) / span) * (h - 12)] as const);
  const line = xy.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  const color = down ? "var(--err)" : "var(--mint)";
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <path d={`${line} L${w} ${h} L0 ${h} Z`} fill={color} opacity=".1" />
      <path d={line} fill="none" stroke={color} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function Spinner() {
  return <span className="spin" aria-hidden="true" />;
}
