"use client";
// Hero illustration, drawn in code: a faceted core inside a wireframe lattice, with three balls
// orbiting on a tilted ring: the three highest market caps, and the brand mark for any empty slot.
import { useEffect, useRef } from "react";
import Link from "next/link";
import type { TokenView } from "@/lib/types";
import { Avatar, LogoMark } from "../ui";

type V = [number, number, number];
const PHI = (1 + Math.sqrt(5)) / 2;
const norm = (v: V): V => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
};
const ICO: V[] = [
  [0, 1, PHI], [0, -1, PHI], [0, 1, -PHI], [0, -1, -PHI],
  [1, PHI, 0], [-1, PHI, 0], [1, -PHI, 0], [-1, -PHI, 0],
  [PHI, 0, 1], [-PHI, 0, 1], [PHI, 0, -1], [-PHI, 0, -1],
].map((v) => norm(v as V));
const d2 = (a: V, b: V) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
const near = (a: V, b: V, len: number) => Math.abs(Math.sqrt(d2(a, b)) - len) < 0.02;
const ICO_EDGE = Math.sqrt(d2(ICO[0], ICO[1]));
const FACES: [number, number, number][] = [];
for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) for (let k = j + 1; k < 12; k++) {
  if (near(ICO[i], ICO[j], ICO_EDGE) && near(ICO[j], ICO[k], ICO_EDGE) && near(ICO[i], ICO[k], ICO_EDGE)) FACES.push([i, j, k]);
}
// geodesic lattice: icosahedron vertices + edge midpoints pushed onto the sphere
const LAT: V[] = [...ICO];
for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) {
  if (near(ICO[i], ICO[j], ICO_EDGE)) LAT.push(norm([(ICO[i][0] + ICO[j][0]) / 2, (ICO[i][1] + ICO[j][1]) / 2, (ICO[i][2] + ICO[j][2]) / 2]));
}
const LAT_EDGES: [number, number][] = [];
for (let i = 0; i < LAT.length; i++) for (let j = i + 1; j < LAT.length; j++) if (d2(LAT[i], LAT[j]) < 0.42) LAT_EDGES.push([i, j]);

const rot = (v: V, ay: number, ax: number): V => {
  const x = v[0] * Math.cos(ay) + v[2] * Math.sin(ay);
  const z = -v[0] * Math.sin(ay) + v[2] * Math.cos(ay);
  const y = v[1] * Math.cos(ax) - z * Math.sin(ax);
  return [x, y, v[1] * Math.sin(ax) + z * Math.cos(ax)];
};
const TILT = 1.2;
const ROLL = -0.2;
/** Point of the orbit ring at angle a (unit radius), in view space. */
const ring = (a: number): V => {
  const x = Math.cos(a);
  const z = Math.sin(a);
  const y = -z * Math.cos(TILT);
  const zz = z * Math.sin(TILT);
  return [x * Math.cos(ROLL) - y * Math.sin(ROLL), x * Math.sin(ROLL) + y * Math.cos(ROLL), zz];
};

export default function Orbit({ tokens, count, live }: { tokens: TokenView[]; count: number; live: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const SLOTS = 3;
  const sats = [...tokens].sort((a, b) => (b.mcapUsd ?? b.mcap) - (a.mcapUsd ?? a.mcap)).slice(0, SLOTS);

  useEffect(() => {
    const cv = canvas.current;
    const el = box.current;
    if (!cv || !el) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let w = 0;
    let h = 0;
    const size = () => {
      const r = el.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = r.width;
      h = r.height;
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(el);

    const draw = (ms: number) => {
      const t = still ? 0 : ms / 1000;
      const cx = w / 2;
      const cy = h / 2;
      const R = Math.min(w, h) * 0.27;
      const RR = Math.min(w * 0.46, R * 2.05);
      ctx.clearRect(0, 0, w, h);
      const P = (v: V, r: number): [number, number, number] => {
        const s = 3.2 / (3.2 - v[2] * 0.5);
        return [cx + v[0] * r * s, cy + v[1] * r * s, v[2]];
      };
      const ringPath = (r: number, from: number, to: number, alpha: number) => {
        ctx.beginPath();
        for (let i = 0; i <= 64; i++) {
          const a = from + ((to - from) * i) / 64;
          const [x, y] = P(ring(a), r);
          if (i) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
        }
        ctx.strokeStyle = `rgba(244,255,252,${alpha})`;
        ctx.lineWidth = 1.2;
        ctx.stroke();
      };
      // back half of the rings
      ringPath(RR, Math.PI, 2 * Math.PI, 0.3);
      ringPath(RR * 0.62, Math.PI, 2 * Math.PI, 0.14);

      const ay = t * 0.22;
      const ax = 0.35 + Math.sin(t * 0.13) * 0.08;
      // lattice
      const lp = LAT.map((v) => P(rot(v, -ay * 0.6, ax), R * 1.28));
      for (const [i, j] of LAT_EDGES) {
        const z = (lp[i][2] + lp[j][2]) / 2;
        ctx.beginPath();
        ctx.moveTo(lp[i][0], lp[i][1]);
        ctx.lineTo(lp[j][0], lp[j][1]);
        ctx.strokeStyle = `rgba(81,232,155,${0.1 + (z + 1) * 0.16})`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      // core
      const cp = ICO.map((v) => rot(v, ay, ax));
      const faces = FACES.map((f) => {
        const [a, b, c] = [cp[f[0]], cp[f[1]], cp[f[2]]];
        const n = norm([a[0] + b[0] + c[0], a[1] + b[1] + c[1], a[2] + b[2] + c[2]]);
        return { f, z: n[2], lit: Math.max(0, n[0] * -0.45 + n[1] * -0.6 + n[2] * 0.66) };
      }).sort((a, b) => a.z - b.z);
      for (const { f, z, lit } of faces) {
        if (z < -0.05) continue;
        const [a, b, c] = f.map((i) => P(cp[i], R * 0.86));
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.lineTo(c[0], c[1]);
        ctx.closePath();
        const g = Math.round(10 + lit * 46);
        ctx.fillStyle = `rgb(${Math.round(2 + lit * 14)},${g},${Math.round(8 + lit * 40)})`;
        ctx.fill();
        ctx.strokeStyle = `rgba(81,232,155,${0.22 + lit * 0.4})`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      // front half of the rings
      ringPath(RR, 0, Math.PI, 0.55);
      ringPath(RR * 0.62, 0, Math.PI, 0.2);

      // satellites
      const nodes = el.querySelectorAll<HTMLElement>(".sat");
      nodes.forEach((n, i) => {
        const a = t * 0.32 + (i * 2 * Math.PI) / Math.max(nodes.length, 3) + 0.6;
        const v = ring(a);
        const [x, y, z] = P(v, RR);
        const s = 0.78 + (z + 1) * 0.2;
        n.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${s.toFixed(3)})`;
        n.style.zIndex = z > 0 ? "3" : "1";
        n.style.opacity = z > 0 ? "1" : "0.75";
      });
      if (!still) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [sats.length]);

  return (
    <div className="orbit" ref={box} aria-label={`${count} tokens orbiting a lattice core`}>
      <canvas ref={canvas} style={{ zIndex: 2, pointerEvents: "none" }} />
      {sats.map((t) => (
        <Link key={t.address} href={`/launchpad/t/${t.address}`} className="sat" title={`$${t.symbol}`}>
          <Avatar symbol={t.symbol} image={t.image} address={t.address} />
        </Link>
      ))}
      {Array.from({ length: SLOTS - sats.length }, (_, i) => (
        <span key={`brand-${i}`} className="sat" aria-hidden="true" style={{ display: "grid", placeItems: "center", background: "var(--panel)", color: "var(--mint)" }}>
          <LogoMark size={30} />
        </span>
      ))}
      <span className="caption">{!live ? "Not live yet" : count === 0 ? "No token in orbit yet" : `${count} token${count === 1 ? "" : "s"} in orbit`}</span>
    </div>
  );
}
