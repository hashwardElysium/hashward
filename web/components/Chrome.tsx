"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAccount, useConnect, useDisconnect } from "wagmi";
import { cfg, explorerAddress, live } from "@/lib/config";
import { errText, short } from "@/lib/format";
import { useMounted, useStateData } from "@/lib/hooks";
import { IconArrow, IconMenu, IconX, LogoMark } from "./ui";

const LINKS = [
  { id: "home", href: "/", label: "Home" },
  { id: "vault", href: "/#vault", label: "Vault" },
  { id: "identity", href: "/#identity", label: "Identity" },
  { id: "analytics", href: "/analytics", label: "Analytics" },
  { id: "launchpad", href: "/launchpad", label: "Launchpad" },
  { id: "docs", href: "/docs", label: "Docs" },
];

export function ConnectButton({ className = "btn btn-chip btn-wallet", block = false }: { className?: string; block?: boolean }) {
  const mounted = useMounted();
  const { address, isConnected, chainId } = useAccount();
  const { connectors, connectAsync } = useConnect();
  const { disconnect } = useDisconnect();
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const list = connectors.filter((c, i, a) => a.findIndex((x) => x.name === c.name) === i);
  const connect = async (id: string) => {
    setErr(null);
    const c = connectors.find((x) => x.uid === id);
    if (!c) return;
    try {
      await connectAsync({ connector: c, chainId: cfg.chainId });
      setOpen(false);
    } catch (e) {
      setErr(/provider not found|not found/i.test(String((e as Error)?.message)) ? "No browser wallet found. Install one (Rabby, MetaMask…) and reload." : errText(e));
    }
  };
  const connected = mounted && isConnected && address;
  const wrong = connected && chainId !== cfg.chainId;

  return (
    <div ref={box} style={{ position: "relative", display: block ? "block" : "inline-flex" }}>
      <button
        type="button"
        className={`${className}${connected ? " connected" : ""}${wrong ? " wrong" : ""}`}
        onClick={() => {
          if (!connected && list.length === 1) void connect(list[0].uid);
          setOpen((o) => (connected || list.length !== 1 ? !o : true));
        }}
      >
        <span className="dot" aria-hidden="true" />
        <span className="wl">{connected ? short(address) : "Connect wallet"}</span>
      </button>
      {open && (connected || list.length !== 1 || err) ? (
        // In a card (block button) the menu is laid out in the flow: a floating menu would be clipped by the card.
        <div className="wallet-menu" role="menu" style={block ? { position: "static", marginTop: 8, minWidth: 0, boxShadow: "none" } : undefined}>
          {connected ? (
            <>
              <div className="wm-note">
                {cfg.chainName}
                {wrong ? " · wallet is on another network; it will be asked to switch before a transaction" : ""}
              </div>
              {explorerAddress(address) ? (
                <a href={explorerAddress(address)} target="_blank" rel="noopener noreferrer">View on explorer<span className="faint">↗</span></a>
              ) : null}
              <button type="button" onClick={() => { disconnect(); setOpen(false); }}>Disconnect</button>
            </>
          ) : (
            <>
              {list.length !== 1 ? list.map((c) => (
                <button key={c.uid} type="button" onClick={() => void connect(c.uid)}>
                  {c.name === "Injected" ? "Browser wallet" : c.name}
                  <span className="faint">→</span>
                </button>
              )) : null}
              {err ? <div className="wm-note wm-err">{err}</div> : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function TopBar() {
  const path = usePathname();
  const [hash, setHash] = useState("");
  const [open, setOpen] = useState(false);
  const dock = useRef<HTMLElement>(null);
  const [glow, setGlow] = useState<{ x: number; w: number; ready: boolean }>({ x: 0, w: 0, ready: false });
  const { data } = useStateData();

  useEffect(() => {
    const read = () => setHash(window.location.hash);
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [path]);

  // on Home, the dock follows the section in view (Vault / Identity are anchors)
  useEffect(() => {
    if (path !== "/") return;
    const onScroll = () => {
      const mark = (id: string) => {
        const el = document.getElementById(id);
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.top < window.innerHeight * 0.45 && r.bottom > window.innerHeight * 0.3;
      };
      setHash(mark("vault") ? "#vault" : mark("identity") ? "#identity" : "");
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [path]);

  const active = path.startsWith("/launchpad") ? "launchpad" : path.startsWith("/analytics") ? "analytics" : path.startsWith("/docs") ? "docs" : hash === "#vault" ? "vault" : hash === "#identity" ? "identity" : "home";

  useLayoutEffect(() => {
    const el = dock.current?.querySelector<HTMLElement>("a.on");
    if (el) setGlow((g) => ({ x: el.offsetLeft, w: el.offsetWidth, ready: g.w !== 0 }));
  }, [active]);

  const pt = data?.revenue?.platformToken;
  const ptSym = data?.revenue?.platformSymbol;

  return (
    <header className="topbar">
      <div className="rail">
        <Link className="brand-chip" href="/" aria-label={`${cfg.brand} home`}><LogoMark size={30} /></Link>
        <nav className={`dock${glow.ready ? " ready" : ""}${open ? " open" : ""}`} ref={dock} aria-label="Main">
          <span className="glow" aria-hidden="true" style={{ width: glow.w, transform: `translateX(${glow.x}px)` }} />
          {LINKS.map((l) => (
            <Link key={l.id} href={l.href} className={active === l.id ? "on" : ""} onClick={() => setOpen(false)}>{l.label}</Link>
          ))}
        </nav>
        <div className="actions">
          {cfg.xUrl ? (
            <a className="btn btn-chip btn-social" href={cfg.xUrl} target="_blank" rel="noopener noreferrer" aria-label={`${cfg.brand} on X`}><IconX /></a>
          ) : null}
          <ConnectButton />
          {live && pt && ptSym ? (
            <Link className="btn btn-chip btn-cta" href={`/launchpad/t/${pt}`}>
              <span className="mark3" aria-hidden="true"><i /><i /><i /></span><span>Buy<span className="long"> ${ptSym}</span></span><IconArrow />
            </Link>
          ) : (
            <Link className="btn btn-chip btn-cta" href="/launchpad/launch">
              <span className="mark3" aria-hidden="true"><i /><i /><i /></span><span>Launch<span className="long"> a token</span></span><IconArrow />
            </Link>
          )}
          <button className="menu-btn" type="button" aria-label="Open menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}><IconMenu /></button>
        </div>
      </div>
    </header>
  );
}

export function Footer() {
  return (
    <footer className="site">
      <div className="rail">
        <nav className="footnav" aria-label="More">
          <Link href="/#how">How it works</Link>
          <Link href="/#identity">Identity</Link>
          <Link href="/#vault">Vault</Link>
          <Link href="/analytics">Analytics</Link>
          <Link href="/launchpad">Launchpad</Link>
          <span className="sep" />
          <Link className="soc" href="/docs">Docs</Link>
          <Link className="soc" href="/docs#contracts">Contracts</Link>
          {cfg.githubUrl ? <a className="soc" href={cfg.githubUrl} target="_blank" rel="noopener noreferrer">GitHub</a> : null}
          {cfg.xUrl ? <a className="soc" href={cfg.xUrl} target="_blank" rel="noopener noreferrer">X</a> : null}
        </nav>
        <p>
          Informational only; not financial, legal or tax advice. Tokens launched here are created by their users, can lose all of their value
          and carry no promise of any kind. Hash-based signatures protect the attestation of a token and the funds held in a quantum vault;
          the wallet that pays gas and the chain itself still rely on today&apos;s cryptography.
        </p>
        <div className="row">
          <span>Built on {cfg.chainName} · Uniswap v4 · WOTS+ (RFC 8391, keccak256)</span>
          <span className="mono">{cfg.launchpad ? (explorerAddress(cfg.launchpad) ? <a href={explorerAddress(cfg.launchpad)} target="_blank" rel="noopener noreferrer">Launchpad {short(cfg.launchpad)} · verified source ↗</a> : `Launchpad ${short(cfg.launchpad)}`) : "Contracts not live yet"}</span>
        </div>
      </div>
    </footer>
  );
}
