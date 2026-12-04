"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { bytesToHex, erc20Abi, parseUnits, type Address, type Hex } from "viem";
import { useAccount } from "wagmi";
import { launchpadAbi, registryAbi } from "@pq/abis";
import * as D from "@pq/digests";
import { sealDetails } from "@pq/seal";
import { getSigned, leafSlot, pickLeaf } from "@pq/store";
import { C, cfg, live, ZERO, ZERO32 } from "@/lib/config";
import { MAX_FEE_PCT, MIN_FEE_PCT, feeParts, pct } from "@/lib/fees";
import { errText, short } from "@/lib/format";
import { useMounted, useNow, useSend, useStateData, useWalletData } from "@/lib/hooks";
import { useChainIdentity, useIdentity } from "@/lib/identity";
import { clearPending, loadPending, savePending } from "@/lib/pending";
import { publicClient } from "@/lib/wagmi";
import { ConnectButton } from "../Chrome";
import { Avatar, IconImage, Spinner, Tags } from "../ui";
import SubNav from "./SubNav";

/** Public fields of a launch that is signed but not mined yet (never a secret of the identity). */
type PendingLaunch = {
  fp: string;
  wallet: string;
  root: Hex;
  leaf: number;
  salt: Hex;
  token: Address;
  name: string;
  symbol: string;
  uri: string;
  image: string | null;
  quote: Address;
  flags: number;
  /** pool fee, hundredths of a bip */
  fee: number;
  devBuy: string;
  quoteDecimals: number;
  /** sealed launch: the AES key (revealed at launch as sealSalt), ciphertext and seal time */
  seal: { key: Hex; ciphertext: Hex; commitment: Hex; at: number | null; seen?: number } | null;
};

const bytes = (s: string) => new TextEncoder().encode(s).length;
const SEAL_DELAY = 60;

export default function LaunchForm() {
  const router = useRouter();
  const mounted = useMounted();
  const { address } = useAccount();
  const pq = useIdentity();
  const chain = useChainIdentity(mounted ? address : undefined);
  const wallet = useWalletData(mounted ? address : undefined);
  const { data } = useStateData();
  const { write } = useSend();
  const now = useNow(1000);

  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [description, setDescription] = useState("");
  const [website, setWebsite] = useState("");
  const [x, setX] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [quote, setQuote] = useState<string>(ZERO);
  const [quantum, setQuantum] = useState(false);
  const [rewards, setRewards] = useState(false);
  const [sealed, setSealed] = useState(false);
  const [feePct, setFeePct] = useState("1");
  const [devBuy, setDevBuy] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingLaunch | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const pendKey = address ? `launch:${cfg.chainId}:${address.toLowerCase()}` : "";
  useEffect(() => {
    setPending(pendKey ? loadPending<PendingLaunch>(pendKey) : null);
  }, [pendKey]);
  useEffect(() => {
    if (!file) return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const quotes = (data?.quotes ?? []).filter((q) => q.enabled);
  const q = quotes.find((k) => k.address === quote.toLowerCase()) ?? { address: ZERO, symbol: cfg.nativeSymbol, decimals: 18, enabled: true };
  const flags = (quantum ? D.FLAG_QUANTUM : 0) | (rewards ? D.FLAG_REWARDS : 0);
  const feeNum = Number(feePct);
  const feeOk = feePct !== "" && feeNum >= MIN_FEE_PCT && feeNum <= MAX_FEE_PCT;
  const fee = feeOk ? Math.round(feeNum * 10000) : 10000;
  const feeLabel = pct(fee / 10000);
  const parts = useMemo(() => feeParts(data?.revenue, rewards, fee / 10000), [data?.revenue, rewards, fee]);

  const id = pq.identity;
  const reg = chain.data;
  const registered = Boolean(id && reg && reg.root.toLowerCase() === pq.rootHex);
  const hasVault = Boolean(wallet.data?.vault);
  const sealPending = pending?.seal ?? null;
  // counted on this device's clock from the moment the seal was seen mined (chain time can differ from it)
  const sealLeft = sealPending?.at ? Math.max(0, Math.ceil((sealPending.seen ?? sealPending.at) + SEAL_DELAY + 3 - now)) : null;

  const pickFile = (f: File | null) => {
    setError(null);
    if (!f) return setFile(null);
    if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(f.type)) return setError("Image must be a PNG, JPG, WEBP or GIF file.");
    if (f.size > 4 * 1024 * 1024) return setError("Image is larger than 4 MB.");
    setFile(f);
  };

  const problems: string[] = [];
  if (!name.trim()) problems.push("name");
  else if (bytes(name.trim()) > 64) problems.push("name too long");
  if (!symbol.trim()) problems.push("symbol");
  else if (bytes(symbol.trim()) > 16) problems.push("symbol too long");
  for (const [label, val] of [["website", website], ["X link", x]] as const) if (val.trim() && !/^https:\/\/[^\s<>"']+$/.test(val.trim())) problems.push(`${label} must start with https://`);
  if (!feeOk) problems.push(`pool fee between ${MIN_FEE_PCT}% and ${MAX_FEE_PCT}%`);
  if (devBuy && !(Number(devBuy) >= 0)) problems.push("dev buy amount");

  /** Sends the launch transaction for a prepared (signed) launch. */
  const sendLaunch = async (p: PendingLaunch) => {
    // already launched (e.g. the receipt was missed): nothing to send again
    const code = await publicClient.getCode({ address: p.token });
    if (code && code !== "0x") {
      clearPending(pendKey);
      setPending(null);
      router.push(`/launchpad/t/${p.token}`);
      return;
    }
    const payload = D.launchPayload({ token: p.token, name: p.name, symbol: p.symbol, uri: p.uri, quote: p.quote, flags: p.flags, fee: p.fee });
    const digest = D.messageDigest({ chainId: BigInt(cfg.chainId), registry: C.registry, consumer: C.launchpad, account: p.wallet as Address, root: p.root, leaf: p.leaf, payload });
    // the signature made when the launch was prepared is in the one-key-one-message store
    const rec = getSigned(window.localStorage, leafSlot(p.root, p.leaf));
    const sig = rec && rec.digest.toLowerCase() === digest.toLowerCase() ? rec.signature : pq.signLeaf(C.launchpad, p.leaf, payload, `launch ${p.symbol}`);
    const dev = BigInt(p.devBuy);
    if (dev > 0n && p.quote !== ZERO) {
      const allowance = await publicClient.readContract({ address: p.quote, abi: erc20Abi, functionName: "allowance", args: [p.wallet as Address, C.launchpad] });
      if (allowance < dev) {
        setBusy("Approving the pair asset");
        await write({ address: p.quote, abi: erc20Abi, functionName: "approve", args: [C.launchpad, dev] });
      }
    }
    setBusy("Launching");
    const params = { name: p.name, symbol: p.symbol, uri: p.uri, quote: p.quote, flags: p.flags, fee: p.fee, devBuy: dev, minTokensOut: dev > 0n ? 1n : 0n, sealSalt: p.seal ? p.seal.key : ZERO32, salt: p.salt };
    await write({ address: C.launchpad, abi: launchpadAbi, functionName: "launch", args: [params, BigInt(p.leaf), sig], value: p.quote === ZERO ? dev : 0n });
    clearPending(pendKey);
    setPending(null);
    router.push(`/launchpad/t/${p.token}`);
  };

  const start = async () => {
    if (!address || !id || !pq.rootHex || busy) return;
    setError(null);
    setBusy("Preparing");
    try {
      const root = pq.rootHex;
      const dev = devBuy ? parseUnits(devBuy, q.decimals) : 0n;
      if (dev > 0n) {
        const bal = quote === ZERO ? await publicClient.getBalance({ address }) : await publicClient.readContract({ address: quote as Address, abi: erc20Abi, functionName: "balanceOf", args: [address] });
        if (bal < dev) throw new Error(`Dev buy is larger than your ${q.symbol} balance.`);
      }
      const fp = JSON.stringify([name.trim(), symbol.trim(), description.trim(), website.trim(), x.trim(), file ? [file.name, file.size, file.lastModified] : null, quote, flags, fee, dev.toString(), sealed, root]);
      let p = pending && pending.fp === fp && pending.wallet === address.toLowerCase() ? pending : null;
      if (!p) {
        setBusy("Uploading metadata");
        const form = new FormData();
        form.set("name", name.trim());
        form.set("symbol", symbol.trim());
        form.set("description", description.trim());
        form.set("website", website.trim());
        form.set("x", x.trim());
        if (file) form.set("image", file);
        const up = await fetch("/api/upload", { method: "POST", body: form });
        const uj = (await up.json()) as { uri?: string; image?: string | null; error?: string };
        if (!up.ok || !uj.uri) throw new Error(uj.error || "Metadata upload failed.");

        setBusy("Preparing the signature");
        const used = await publicClient.readContract({ address: C.registry, abi: registryAbi, functionName: "usedLeaves", args: [root] });
        const leaf = pickLeaf(window.localStorage, root, used);
        const salt = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
        const token = await publicClient.readContract({ address: C.launchpad, abi: launchpadAbi, functionName: "predictToken", args: [address, root, BigInt(leaf), salt] });
        p = { fp, wallet: address.toLowerCase(), root, leaf, salt, token, name: name.trim(), symbol: symbol.trim(), uri: uj.uri, image: uj.image ?? null, quote: quote as Address, flags, fee, devBuy: dev.toString(), quoteDecimals: q.decimals, seal: null };
      }
      const fields = { name: p.name, symbol: p.symbol, uri: p.uri, quote: p.quote, flags: p.flags, fee: p.fee };
      const payload = D.launchPayload({ token: p.token, ...fields });
      const onchain = await publicClient.readContract({ address: C.launchpad, abi: launchpadAbi, functionName: "launchPayload", args: [p.token, { ...fields, devBuy: 0n, minTokensOut: 0n, sealSalt: ZERO32, salt: p.salt }] });
      if (onchain !== payload) throw new Error("The launch payload computed here differs from the contract's. Nothing was signed.");

      // the record is written before the key signs, so the same message can always be sent again
      savePending(pendKey, p);
      setPending(p);
      pq.signLeaf(C.launchpad, p.leaf, payload, `launch ${p.symbol}`);

      if (sealed) {
        if (!p.seal) {
          const s = await sealDetails({ token: p.token, ...fields });
          p = { ...p, seal: { key: s.key, ciphertext: s.ciphertext, commitment: D.sealCommitment(address, payload, s.key), at: null } };
          savePending(pendKey, p);
          setPending(p);
        }
        if (!p.seal!.at) await sendSeal(p);
        return;
      }
      await sendLaunch(p);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const sendSeal = async (p: PendingLaunch) => {
    if (!p.seal) return;
    setBusy("Sealing");
    let at = Number(await publicClient.readContract({ address: C.launchpad, abi: launchpadAbi, functionName: "sealedAt", args: [p.seal.commitment] }));
    if (!at) {
      const rc = await write({ address: C.launchpad, abi: launchpadAbi, functionName: "seal", args: [p.seal.commitment, p.seal.ciphertext] });
      at = Number((await publicClient.getBlock({ blockNumber: rc.blockNumber })).timestamp);
    }
    const head = Number((await publicClient.getBlock()).timestamp);
    const next = { ...p, seal: { ...p.seal, at, seen: Date.now() / 1000 - Math.max(0, head - at) } };
    savePending(pendKey, next);
    setPending(next);
  };

  const guarded = (label: string, fn: () => Promise<void>) => async () => {
    setError(null);
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const discard = () => {
    clearPending(pendKey);
    setPending(null);
    setError(null);
  };

  const ready = live && mounted && address && id && registered && (!quantum || hasVault) && problems.length === 0;
  const showName = sealPending ? pending!.name : name.trim() || "Your token";
  const showSymbol = sealPending ? pending!.symbol : symbol.trim() || "SYMBOL";

  return (
    <main id="top">
      <section className="lp-head">
        <div className="rail">
          <SubNav active="launch" />
          <span className="eyebrow">Launch on {cfg.chainName} · Uniswap v4</span>
          <h1>Launch a signed token</h1>
          <p className="sub">A one-time key of your identity signs the token. The contract verifies the signature, burns the key and opens the pool in one transaction.</p>
        </div>
      </section>
      <div className="rail lp-wrap">
        <div className="launch-grid">
          <div className="card" style={{ display: "block" }}>
            <div className="fsec">
              <div className="fsec-h"><span className="fnum">1</span><h2>Token</h2></div>
              <div className="upl">
                <button type="button" className="ph" onClick={() => fileRef.current?.click()} aria-label="Choose token image">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {preview ? <img src={preview} alt="" /> : <IconImage />}
                </button>
                <div className="meta">
                  <b>Token image</b>
                  <span>PNG, JPG, WEBP or GIF · square works best · max 4 MB</span>
                  <button type="button" className="btn btn-outline btn-sm" onClick={() => fileRef.current?.click()}>{file ? "Change image" : "Upload image"}</button>
                  <input ref={fileRef} id="tokenImage" type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e) => pickFile(e.target.files?.[0] ?? null)} />
                </div>
              </div>
              <div className="frow">
                <div className="field"><label htmlFor="tname">Name <span className="hint">{bytes(name.trim())}/64</span></label><input id="tname" type="text" placeholder="Your token name" value={name} onChange={(e) => setName(e.target.value)} /></div>
                <div className="field"><label htmlFor="tsym">Symbol <span className="hint">{bytes(symbol.trim())}/16</span></label><input id="tsym" type="text" placeholder="TICKER" value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase().replace(/\s/g, ""))} /></div>
              </div>
              <div className="field"><label htmlFor="tdesc">Description</label><textarea id="tdesc" maxLength={600} placeholder="What this token is." value={description} onChange={(e) => setDescription(e.target.value)} /></div>
              <div className="frow">
                <div className="field"><label htmlFor="tweb">Website</label><input id="tweb" type="text" placeholder="https://…" value={website} onChange={(e) => setWebsite(e.target.value)} /></div>
                <div className="field"><label htmlFor="tx">X</label><input id="tx" type="text" placeholder="https://x.com/…" value={x} onChange={(e) => setX(e.target.value)} /></div>
              </div>
            </div>
            <div className="fsec">
              <div className="fsec-h"><span className="fnum">2</span><h2>Pair</h2></div>
              <div className="field">
                <select value={quote} onChange={(e) => setQuote(e.target.value)} aria-label="Pair asset" disabled={quotes.length <= 1}>
                  {quotes.length ? quotes.map((k) => <option key={k.address} value={k.address}>{k.symbol || short(k.address)}</option>) : <option value={ZERO}>{cfg.nativeSymbol}</option>}
                </select>
                <span className="hint">Fees are collected in the pair asset. {quotes.length <= 1 ? `${cfg.nativeSymbol} is the only pair asset enabled on the launchpad today.` : "The list is the set of pair assets enabled on the launchpad contract."}</span>
              </div>
            </div>
            <div className="fsec">
              <div className="fsec-h"><span className="fnum">3</span><h2>Mode</h2></div>
              <div className="choice" role="group" aria-label="Launch mode">
                <button type="button" className={quantum ? "" : "on"} onClick={() => setQuantum(false)}><b>Standard</b><span>Your dev buy is sent to your wallet.</span></button>
                <button type="button" className={quantum ? "on" : ""} onClick={() => setQuantum(true)}><b>Quantum</b><span>Your dev buy is sent to your quantum vault. The vault must exist.</span></button>
              </div>
              <button type="button" className={`switch${rewards ? " on" : ""}`} aria-pressed={rewards} onClick={() => setRewards((v) => !v)}>
                <span><b>Rewards</b><span className="d">Half of the token&apos;s {q.symbol} fees is paid to the quantum vaults that hold it, pro rata.</span></span><span className="knob" aria-hidden="true" />
              </button>
              <button type="button" className={`switch${sealed ? " on" : ""}`} aria-pressed={sealed} onClick={() => setSealed((v) => !v)}>
                <span><b>Sealed launch</b><span className="d">Two transactions: an encrypted commitment first, the launch at least 60 seconds later.</span></span><span className="knob" aria-hidden="true" />
              </button>
            </div>
            <div className="fsec">
              <div className="fsec-h"><span className="fnum">4</span><h2>Pool fee</h2></div>
              <div className="field">
                <div className="io" style={{ padding: "8px 14px" }}>
                  <div className="io-row"><input type="text" inputMode="decimal" placeholder="1" aria-label="Pool fee in percent" value={feePct} onChange={(e) => setFeePct(e.target.value.replace(/[^0-9.]/g, ""))} /><span className="cur">%</span></div>
                </div>
                <div className="quick">{["0.3", "1", "2", "3", "5"].map((v) => <button key={v} type="button" className={feePct === v ? "on" : ""} onClick={() => setFeePct(v)}>{v}%</button>)}</div>
                <span className="hint">Charged by the pool on every buy and sell, between {MIN_FEE_PCT}% and {MAX_FEE_PCT}%. Your one-time key signs it with the rest of the launch, and it cannot be changed afterwards.</span>
              </div>
            </div>
            <div className="fsec">
              <div className="fsec-h"><span className="fnum">5</span><h2>Dev buy</h2><small>optional</small></div>
              <div className="field">
                <div className="io" style={{ padding: "8px 14px" }}>
                  <div className="io-row"><input type="text" inputMode="decimal" placeholder="0" aria-label="Dev buy amount" value={devBuy} onChange={(e) => setDevBuy(e.target.value.replace(/[^0-9.]/g, ""))} /><span className="cur">{q.symbol}</span></div>
                </div>
                <div className="quick">{["0.1", "0.5", "1", "5"].map((v) => <button key={v} type="button" className={devBuy === v ? "on" : ""} onClick={() => setDevBuy(devBuy === v ? "" : v)}>{v} {q.symbol}</button>)}</div>
                <span className="hint">Bought in the launch transaction itself, at the opening price, before anyone else can trade. It pays the same {feeLabel} fee as any buy.</span>
              </div>
            </div>
          </div>

          <div className="card sticky" style={{ display: "block" }}>
            <div className="preview">
              <div className="who">
                {preview && !sealPending ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <span className="avatar xl"><img src={preview} alt="" /></span>
                ) : <Avatar className="xl" symbol={showSymbol === "SYMBOL" ? "?" : showSymbol} image={sealPending ? pending!.image : null} />}
                <div><b>{showName}</b><span>${showSymbol} · {q.symbol} pair · 1B supply</span></div>
              </div>
              <div className="btnrow" style={{ gap: 6 }}><Tags flags={(sealPending ? pending!.flags : flags) | (sealed || sealPending ? 4 : 0)} /></div>
              <div>
                <span className="label">Every {sealPending ? pct(pending!.fee / 10000) : feeLabel} buy fee goes to</span>
                <div className="splitbar" style={{ marginTop: 10 }}>{parts.filter((p) => p.v > 0).map((p) => <i key={p.k} style={{ flexGrow: p.v, flexBasis: 0, background: p.c }} />)}</div>
              </div>
              <div className="legend">{parts.filter((p) => p.v > 0 || p.short === "Vault holders").map((p) => <div key={p.k}><span><i style={{ background: p.c }} />{p.short}</span><b>{pct(p.v)} of each buy</b></div>)}</div>
              <div className="infobox">
                <b>Set at launch.</b> Name, symbol, metadata, pair, mode and pool fee are what your one-time key signs; they cannot be changed afterwards. The token has no owner and no mint function, and the pool&apos;s liquidity cannot be withdrawn. On a sell, the fee is taken in the token and burned.
              </div>

              {sealPending ? (
                <div className="infobox" style={{ borderColor: "rgba(81,232,155,.4)" }}>
                  <b>Sealed launch of ${pending!.symbol}</b>
                  {sealPending.at ? (
                    <>
                      <div style={{ margin: "10px 0 6px" }} className="countdown num">{sealLeft ? `${sealLeft}s` : "Ready"}</div>
                      <div>{sealLeft ? "The commitment is on-chain. The launch opens when the countdown ends." : "The 60 seconds have passed. Launching reveals the key and creates the token."}</div>
                    </>
                  ) : <div style={{ marginTop: 6 }}>The launch is signed, but the seal transaction is not mined yet.</div>}
                  <div className="kvline" style={{ marginTop: 10 }}><span>Token address</span><b className="mono">{short(pending!.token)}</b></div>
                  <div className="kvline"><span>One-time key</span><b>#{pending!.leaf}</b></div>
                </div>
              ) : (
                <div className="checks">
                  <div className={mounted && address ? "ok" : ""}><span className={`sdot ${mounted && address ? "on" : ""}`} />Wallet connected</div>
                  <div className={id ? "ok" : ""}><span className={`sdot ${id ? "on" : ""}`} />{id ? "Keys derived in this tab" : <span>Keys derived · <Link href="/#identity">go to Identity</Link></span>}</div>
                  <div className={registered ? "ok" : ""}><span className={`sdot ${registered ? "on" : id && reg ? "warn" : ""}`} />{registered ? "Identity registered on-chain" : id && reg ? <span>Derived keys do not match the registered identity · <Link href="/#identity">check</Link></span> : <span>Identity registered · <Link href="/#identity">register</Link></span>}</div>
                  {quantum ? <div className={hasVault ? "ok" : ""}><span className={`sdot ${hasVault ? "on" : ""}`} />{hasVault ? "Quantum vault exists" : <span>Quantum vault · <Link href="/#vault">create it</Link></span>}</div> : null}
                </div>
              )}

              {error ? <div className="alert err">{error}</div> : null}
              {!live ? (
                <button className="btn btn-primary btn-block" type="button" disabled>Not live yet</button>
              ) : !mounted || !address ? (
                <ConnectButton className="btn btn-primary btn-block" block />
              ) : sealPending ? (
                <>
                  {sealPending.at ? (
                    <button className="btn btn-primary btn-block" type="button" disabled={Boolean(busy) || Boolean(sealLeft)} onClick={guarded("Launching", () => sendLaunch(pending!))}>{busy ? <><Spinner /> {busy}</> : sealLeft ? `Launch in ${sealLeft}s` : "Launch now"}</button>
                  ) : (
                    <button className="btn btn-primary btn-block" type="button" disabled={Boolean(busy)} onClick={guarded("Sealing", () => sendSeal(pending!))}>{busy ? <><Spinner /> {busy}</> : "Send the seal"}</button>
                  )}
                  <button className="btn btn-outline btn-block btn-sm" type="button" disabled={Boolean(busy)} onClick={discard}>Discard this sealed launch</button>
                  <span className="hint" style={{ fontSize: 12.5, color: "var(--muted)" }}>Discarding gives up one-time key #{pending!.leaf}: it has signed this launch and cannot sign another.</span>
                </>
              ) : (
                <>
                  <button className="btn btn-primary btn-block" type="button" disabled={!ready || Boolean(busy)} onClick={start}>
                    {busy ? <><Spinner /> {busy}</> : sealed ? "Sign and seal" : `Sign and launch${devBuy && Number(devBuy) > 0 ? ` · buy ${devBuy} ${q.symbol}` : ""}`}
                  </button>
                  {problems.length && (name || symbol) ? <span style={{ fontSize: 12.5, color: "var(--muted)" }}>Missing or invalid: {problems.join(", ")}.</span> : null}
                  {pending && !pending.seal ? <span style={{ fontSize: 12.5, color: "var(--muted)" }}>One-time key #{pending.leaf} already signed a launch of ${pending.symbol} that is not mined. Launching the same token again reuses it; changing anything uses the next key.</span> : null}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
