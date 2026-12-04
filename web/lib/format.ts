import { cfg } from "./config";

export const short = (a: string, head = 6, tail = 4) => (a.length > head + tail + 1 ? `${a.slice(0, head)}…${a.slice(-tail)}` : a);

/** Compact number: 1,234 · 12.3K · 4.56M · 1.2B. */
export function fmtNum(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return "—";
  const a = Math.abs(n);
  if (a >= 1e9) return (n / 1e9).toFixed(digits) + "B";
  if (a >= 1e6) return (n / 1e6).toFixed(digits) + "M";
  if (a >= 1e4) return (n / 1e3).toFixed(1) + "K";
  if (a >= 100) return n.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (a >= 1) return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (a === 0) return "0";
  return n.toPrecision(3).replace(/\.?0+$/, "").replace(/\.?0+e/, "e");
}

export function fmtUsd(n: number): string {
  if (!Number.isFinite(n)) return "—";
  const a = Math.abs(n);
  if (a >= 1e4) return "$" + fmtNum(n);
  if (a >= 1) return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (a === 0) return "$0";
  return "$" + n.toPrecision(3).replace(/\.?0+$/, "");
}

/** A value in the native coin, in USD when the price is known, otherwise in the coin itself. */
export function fmtValue(native: number, usd: number | null, symbol = cfg.nativeSymbol): string {
  return usd ? fmtUsd(native * usd) : `${fmtNum(native, 2)} ${symbol}`;
}

export const fmtCoin = (n: number, symbol = cfg.nativeSymbol) => `${fmtNum(n, 2)} ${symbol}`;

export function fmtPct(x: number | null, digits = 1): string {
  if (x === null || !Number.isFinite(x)) return "—";
  return `${x >= 0 ? "+" : ""}${(x * 100).toFixed(digits)}%`;
}

export function ago(ts: number, now = Date.now() / 1000): string {
  const s = Math.max(0, Math.floor(now - ts));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function utc(ts: number): string {
  const d = new Date(ts * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC · ${d.getUTCDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]}`;
}

/** Readable message from a wallet / viem / contract error. */
export function errText(e: unknown): string {
  const raw = e as { shortMessage?: string; message?: string; cause?: { shortMessage?: string; data?: { errorName?: string }; reason?: string }; name?: string };
  const msg = raw?.shortMessage || raw?.message || String(e);
  const all = `${msg} ${raw?.cause?.shortMessage ?? ""} ${raw?.cause?.data?.errorName ?? ""} ${raw?.cause?.reason ?? ""} ${raw?.message ?? ""}`;
  const known: [RegExp, string][] = [
    [/User rejected|denied|rejected the request/i, "Request rejected in the wallet."],
    [/\bSEAL\b/, "The sealed launch is not open yet: 60 seconds must pass after the seal."],
    [/NO_VAULT/, "Quantum mode needs a quantum vault. Create it first."],
    [/SLIPPAGE/, "Price moved beyond your slippage setting."],
    [/\bQUOTE\b/, "This pair asset is not enabled."],
    [/\bMETA\b/, "Name, symbol or metadata URI is out of bounds."],
    [/LeafUsed/, "This one-time key has already been used on-chain."],
    [/AlreadyRegistered/, "This wallet already has an identity."],
    [/RootTaken/, "This identity root is already registered."],
    [/InvalidSignature/, "The contract rejected the hash-based signature."],
    [/VaultExists/, "This wallet already has a vault."],
    [/Expired/, "The signed deadline has passed."],
    [/Insufficient\b/, "Amount is larger than the position."],
    [/insufficient funds|exceeds the balance/i, "Not enough balance for this transaction."],
    [/ALLOWANCE/, "Token allowance is too low."],
    [/BALANCE/, "Token balance is too low."],
  ];
  for (const [re, text] of known) if (re.test(all)) return text;
  return msg.split("\n")[0].slice(0, 220);
}
