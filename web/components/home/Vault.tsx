"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { erc20Abi, formatUnits, isAddress, parseUnits, type Address, type Hex } from "viem";
import { useAccount } from "wagmi";
import { tokenAbi, vaultAbi, vaultFactoryAbi } from "@pq/abis";
import * as D from "@pq/digests";
import { KeyDomain } from "@pq/identity";
import { C, cfg, live, ZERO } from "@/lib/config";
import { fmtNum, fmtValue, short } from "@/lib/format";
import { useAction, useMounted, useNow, useSend, useStateData, useWalletData } from "@/lib/hooks";
import { useChainIdentity, useIdentity } from "@/lib/identity";
import { clearPending, loadPending, savePending } from "@/lib/pending";
import { publicClient } from "@/lib/wagmi";
import { ConnectButton } from "../Chrome";
import { CopyButton, Spinner } from "../ui";

type PendingWithdraw = { token: Address; to: Address; amount: string; deadline: string; next: Hex; symbol: string; decimals: number };
type PendingRecover = { newMain: Hex; nextRecovery: Hex; deadline: string };

function VaultPanel() {
  const mounted = useMounted();
  const { address } = useAccount();
  const pq = useIdentity();
  const wallet = useWalletData(mounted ? address : undefined);
  const chainId = useChainIdentity(mounted ? address : undefined);
  // the keys in this tab are the ones registered on-chain for this wallet (not a typo in the passphrase)
  const keysMatch = Boolean(pq.identity && chainId.data && chainId.data.root.toLowerCase() === pq.rootHex);
  const { write, transfer } = useSend();
  const act = useAction();
  const now = useNow(5000);
  const [dep, setDep] = useState("");
  const [asset, setAsset] = useState<string>("native");
  const [other, setOther] = useState("");
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [tick, setTick] = useState(0);

  const vault = wallet.data?.vault ?? null;
  const id = pq.identity;
  const pendKey = vault ? `vault:${cfg.chainId}:${vault.address.toLowerCase()}:${vault.nonce}` : "";
  const [pending, setPending] = useState<PendingWithdraw | null>(null);
  useEffect(() => {
    setPending(pendKey ? loadPending<PendingWithdraw>(pendKey) : null);
  }, [pendKey, tick]);
  useEffect(() => {
    if (address && !to) setTo(address);
  }, [address, to]);

  const head = (status: string, cls = "") => (
    <div className="panel-head"><span>{vault ? vault.address : address ? `Vault of ${short(address)}` : "Quantum vault"}</span><span className={`status ${cls}`}>{status}</span></div>
  );

  if (!live) return <div className="deep">{head("Not live yet")}<div className="in"><p className="muted" style={{ fontSize: 14 }}>The vault factory is not deployed yet.</p></div></div>;
  if (!mounted || !address) {
    return (
      <div className="deep">
        {head("No wallet")}
        <div className="in">
          <div><span className="label">Vault balance</span><div className="bal num">—</div></div>
          <div className="foot"><span className="msg">Connect a wallet to create or open its vault.</span><ConnectButton className="btn btn-primary" /></div>
        </div>
      </div>
    );
  }

  const needKeys = (
    <div className="alert">Signing needs your keys in this tab. <Link href="/#identity">Derive them in the Identity section</Link>, then come back.</div>
  );

  const create = () =>
    act.run("Creating vault", async () => {
      if (!keysMatch) throw new Error("Register your identity first: the vault must be bound to keys you can derive again.");
      const main0 = pq.subHash(KeyDomain.VaultMain, 0);
      const rec0 = pq.subHash(KeyDomain.VaultRecovery, 0);
      await write({ address: C.vaultFactory, abi: vaultFactoryAbi, functionName: "createVault", args: [main0, rec0] });
      await wallet.refetch();
      return "Vault created.";
    });

  if (!vault) {
    return (
      <div className="deep">
        {head(wallet.data ? "No vault yet" : "…")}
        <div className="in">
          <div><span className="label">Vault balance</span><div className="bal num">—</div></div>
          <p className="muted" style={{ fontSize: 14 }}>
            Creating the vault commits two keys derived from your identity: the first withdrawal key and a recovery key. One vault per wallet.
          </p>
          {!id ? needKeys : !keysMatch ? (
            <div className="alert">The keys in this tab are not the identity registered for this wallet. <Link href="/#identity">Register it (or re-derive with the right passphrase)</Link> before creating a vault: a vault bound to keys you cannot derive again would be locked for good.</div>
          ) : null}
          {act.error ? <div className="alert err">{act.error}</div> : null}
          <div className="foot">
            <span className="msg">One transaction. Gas only.</span>
            <button className="btn btn-primary" type="button" disabled={!id || !keysMatch || Boolean(act.busy) || !wallet.data} onClick={create}>{act.busy ? <><Spinner /> {act.busy}</> : "Create my vault"}</button>
          </div>
        </div>
      </div>
    );
  }

  const va = vault.address as Address;
  const claimables = vault.tokens.filter((t) => t.claimable > 0);
  const expired = pending ? Number(pending.deadline) < now : false;

  const deposit = () =>
    act.run("Depositing", async () => {
      const v = parseUnits(dep || "0", 18);
      if (v <= 0n) throw new Error("Enter an amount.");
      await transfer(va, v);
      setDep("");
      await wallet.refetch();
      return `Deposited ${dep} ${cfg.nativeSymbol} into the vault.`;
    });

  const checkKey = async () => {
    const [nonce, current] = await Promise.all([
      publicClient.readContract({ address: va, abi: vaultAbi, functionName: "nonce" }),
      publicClient.readContract({ address: va, abi: vaultAbi, functionName: "pubKeyHash" }),
    ]);
    if (pq.subHash(KeyDomain.VaultMain, Number(nonce)).toLowerCase() !== current.toLowerCase()) {
      throw new Error("The keys in this tab do not control this vault. The passphrase is probably different from the one used when the vault was created.");
    }
    return nonce;
  };

  const sendWithdraw = async (nonce: bigint, p: PendingWithdraw) => {
    const digest = D.vaultWithdrawDigest({ chainId: BigInt(cfg.chainId), vault: va, nonce, token: p.token, to: p.to, amount: BigInt(p.amount), deadline: BigInt(p.deadline), nextPubKeyHash: p.next });
    const key = `vault:${cfg.chainId}:${va.toLowerCase()}:${nonce}`;
    savePending(key, p);
    setTick((t) => t + 1);
    const sig = pq.subSign(va, KeyDomain.VaultMain, Number(nonce), digest, `withdraw ${formatUnits(BigInt(p.amount), p.decimals)} ${p.symbol} to ${p.to}`);
    await write({ address: va, abi: vaultAbi, functionName: "withdraw", args: [p.token, p.to, BigInt(p.amount), BigInt(p.deadline), p.next, sig] });
    clearPending(key);
    setTick((t) => t + 1);
    await wallet.refetch();
    return `Withdrew ${fmtNum(Number(formatUnits(BigInt(p.amount), p.decimals)), 4)} ${p.symbol}. Key #${nonce} is spent; key #${nonce + 1n} is now the vault key.`;
  };

  const withdraw = () =>
    act.run("Signing withdrawal", async () => {
      if (!isAddress(to)) throw new Error("Recipient is not a valid address.");
      if (to.toLowerCase() === va.toLowerCase()) throw new Error("The recipient cannot be the vault itself.");
      if (BigInt(to) === 0n) throw new Error("The recipient cannot be the zero address.");
      let token = ZERO;
      let symbol = cfg.nativeSymbol;
      let decimals = 18;
      if (asset === "other") {
        if (!isAddress(other)) throw new Error("Token address is not valid.");
        token = other as Address;
        [symbol, decimals] = await Promise.all([
          publicClient.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }),
          publicClient.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
        ]);
      } else if (asset !== "native") {
        token = asset as Address;
        symbol = vault.tokens.find((t) => t.address === asset)?.symbol ?? "token";
      }
      const value = parseUnits(amount || "0", decimals);
      if (value <= 0n) throw new Error("Enter an amount.");
      const bal = token === ZERO ? await publicClient.getBalance({ address: va }) : await publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [va] });
      if (value > bal) throw new Error("Amount is larger than the vault balance.");
      const nonce = await checkKey();
      const block = await publicClient.getBlock();
      const p: PendingWithdraw = { token, to: to as Address, amount: value.toString(), deadline: (block.timestamp + 3600n).toString(), next: pq.subHash(KeyDomain.VaultMain, Number(nonce) + 1), symbol, decimals };
      const msg = await sendWithdraw(nonce, p);
      setAmount("");
      return msg;
    });

  const resend = () =>
    act.run("Sending again", async () => {
      if (!pending) return;
      const nonce = await checkKey();
      return sendWithdraw(nonce, pending);
    });

  const recover = () =>
    act.run("Recovering", async () => {
      const [nonce, recoveries, currentRec, block] = await Promise.all([
        publicClient.readContract({ address: va, abi: vaultAbi, functionName: "nonce" }),
        publicClient.readContract({ address: va, abi: vaultAbi, functionName: "recoveries" }),
        publicClient.readContract({ address: va, abi: vaultAbi, functionName: "recoveryKeyHash" }),
        publicClient.getBlock(),
      ]);
      const r = Number(recoveries);
      if (pq.subHash(KeyDomain.VaultRecovery, r).toLowerCase() !== currentRec.toLowerCase()) throw new Error("The keys in this tab do not match this vault's recovery key.");
      const key = `vaultrec:${cfg.chainId}:${va.toLowerCase()}:${r}`;
      // a recovery signed earlier must be sent again unchanged: the recovery key is one-time too
      const p = loadPending<PendingRecover>(key) ?? {
        newMain: pq.subHash(KeyDomain.VaultMain, Number(nonce) + 1),
        nextRecovery: pq.subHash(KeyDomain.VaultRecovery, r + 1),
        deadline: (block.timestamp + 30n * 86400n).toString(),
      };
      savePending(key, p);
      const digest = D.vaultRecoverDigest({ chainId: BigInt(cfg.chainId), vault: va, nonce, newPubKeyHash: p.newMain, nextRecoveryKeyHash: p.nextRecovery, deadline: BigInt(p.deadline) });
      const sig = pq.subSign(va, KeyDomain.VaultRecovery, r, digest, "recover vault");
      await write({ address: va, abi: vaultAbi, functionName: "recover", args: [p.newMain, p.nextRecovery, BigInt(p.deadline), sig] });
      clearPending(key);
      clearPending(pendKey);
      setTick((t) => t + 1);
      await wallet.refetch();
      return "Recovery done. A fresh withdrawal key is installed.";
    });

  const claim = (token: string, symbol: string) =>
    act.run(`Claiming ${symbol}`, async () => {
      await write({ address: token as Address, abi: tokenAbi, functionName: "claim", args: [va] });
      await wallet.refetch();
      return `Rewards of ${symbol} paid into the vault.`;
    });

  // exact on-chain balance: the API's rounded numbers can exceed it by a few wei
  const max = async () => {
    try {
      if (asset === "native") setAmount(formatUnits(await publicClient.getBalance({ address: va }), 18));
      else if (asset !== "other") setAmount(formatUnits(await publicClient.readContract({ address: asset as Address, abi: tokenAbi, functionName: "balanceOf", args: [va] }), 18));
    } catch {}
  };

  return (
    <div className="deep" aria-live="polite">
      <div className="panel-head">
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>{short(va, 10, 8)} <CopyButton value={va} label="Copy vault address" /></span>
        <span className="status ok">Key #{vault.nonce}</span>
      </div>
      <div className="in">
        <div>
          <span className="label">Vault balance</span>
          <div className="bal num">{fmtNum(vault.native, 4)} {cfg.nativeSymbol}</div>
        </div>
        {vault.tokens.length ? (
          <div className="tiles">
            {vault.tokens.slice(0, 6).map((t) => (
              <div key={t.address}><span className="label">{t.symbol}</span><b className="num">{fmtNum(t.balance)}</b></div>
            ))}
          </div>
        ) : null}

        {claimables.length ? (
          <div className="field">
            <span className="flabel">Rewards waiting</span>
            {claimables.map((t) => (
              <div className="kvline" key={t.address} style={{ alignItems: "center" }}>
                <span>{fmtNum(t.claimable, 6)} {cfg.nativeSymbol} from {t.symbol}</span>
                <button className="btn btn-outline btn-sm" type="button" disabled={Boolean(act.busy)} onClick={() => claim(t.address, t.symbol)}>Claim into vault</button>
              </div>
            ))}
          </div>
        ) : null}

        <div className="field">
          <label htmlFor="vdep">Deposit {cfg.nativeSymbol}</label>
          <div className="lookup">
            <input id="vdep" className="input" type="text" inputMode="decimal" placeholder="0.0" value={dep} onChange={(e) => setDep(e.target.value.replace(/[^0-9.]/g, ""))} />
            <button className="btn btn-outline" type="button" disabled={Boolean(act.busy)} onClick={deposit}>Deposit</button>
          </div>
          <span className="hint">A plain transfer to the vault address. Tokens are deposited the same way.</span>
        </div>

        {pending ? (
          <div className={`alert ${expired ? "err" : "warn"}`}>
            {expired ? (
              <>Key #{vault.nonce} signed a withdrawal of {formatUnits(BigInt(pending.amount), pending.decimals)} {pending.symbol} that expired before it was mined. A one-time key cannot sign a second message, so the recovery key has to install the next key.</>
            ) : (
              <>Key #{vault.nonce} already signed a withdrawal of {formatUnits(BigInt(pending.amount), pending.decimals)} {pending.symbol} to {short(pending.to)} that is not mined yet. It can only be sent again unchanged, within {Math.max(0, Math.floor((Number(pending.deadline) - now) / 60))} min.</>
            )}
          </div>
        ) : (
          <div className="field">
            <span className="flabel">Withdraw <span className="hint">signed with one-time key #{vault.nonce}</span></span>
            <div className="frow">
              <select value={asset} onChange={(e) => { setAsset(e.target.value); setAmount(""); }} aria-label="Asset">
                <option value="native">{cfg.nativeSymbol}</option>
                {vault.tokens.filter((t) => t.balance > 0).map((t) => <option key={t.address} value={t.address}>{t.symbol}</option>)}
                <option value="other">Other ERC-20…</option>
              </select>
              <div style={{ position: "relative" }}>
                <input className="input" type="text" inputMode="decimal" placeholder="Amount" aria-label="Amount" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} />
                {asset !== "other" ? <button type="button" onClick={max} style={{ position: "absolute", right: 10, top: 13, border: 0, background: "none", fontSize: 11, fontWeight: 700, letterSpacing: ".1em" }}>MAX</button> : null}
              </div>
            </div>
            {asset === "other" ? <input className="input mono" type="text" placeholder="Token address 0x…" aria-label="Token address" value={other} onChange={(e) => setOther(e.target.value.trim())} /> : null}
            <input className="input mono" type="text" placeholder="Recipient 0x…" aria-label="Recipient" value={to} onChange={(e) => setTo(e.target.value.trim())} />
            <span className="hint">The recipient, amount and a one-hour deadline are part of the signed message. Nobody relaying it can change them.</span>
          </div>
        )}

        {!id ? needKeys : null}
        {act.error ? <div className="alert err">{act.error}</div> : null}
        {act.done ? <div className="alert good">{act.done}</div> : null}
        <div className="foot">
          <span className="msg">Every withdrawal spends the current key and installs the next one.</span>
          {pending ? (
            expired ? (
              <button className="btn btn-primary" type="button" disabled={!id || Boolean(act.busy)} onClick={recover}>{act.busy ? <><Spinner /> {act.busy}</> : "Recover vault"}</button>
            ) : (
              <button className="btn btn-primary" type="button" disabled={!id || Boolean(act.busy)} onClick={resend}>{act.busy ? <><Spinner /> {act.busy}</> : "Send it again"}</button>
            )
          ) : (
            <button className="btn btn-primary" type="button" disabled={!id || Boolean(act.busy)} onClick={withdraw}>{act.busy ? <><Spinner /> {act.busy}</> : "Sign and withdraw"}</button>
          )}
        </div>
      </div>
    </div>
  );
}

export function VaultSection() {
  const { data } = useStateData();
  const s = data?.stats;
  const rewardsTokens = data?.tokens.filter((t) => t.flags & 2).length ?? 0;
  return (
    <section className="sec tight" id="vault">
      <div className="rail duo even">
        <div className="copyc">
          <span className="eyebrow">Quantum vault</span>
          <h2>Funds that only move with <span>a hash-based signature.</span></h2>
          <p>
            A quantum vault is a personal contract with no owner, no pause and no upgrade. {cfg.nativeSymbol} and tokens leave it only when its current one-time key
            signs the withdrawal. The wallet that pays gas has no rights over it. Vaults holding a rewards-mode token receive half of that token&apos;s {cfg.nativeSymbol} fees.
          </p>
          <div className="loop" aria-label="How the vault works">
            <div><b>01 Create</b>Two keys derived from your identity are committed: a withdrawal key and a recovery key.</div>
            <div><b>02 Hold</b>Send {cfg.nativeSymbol} or tokens to the vault address. In Quantum mode a creator&apos;s launch purchase lands here.</div>
            <div><b>03 Claim</b>Fee shares of rewards-mode tokens are paid into the vault, never to a wallet. Anyone can trigger the claim.</div>
            <div><b>04 Withdraw</b>The current key signs recipient, amount and deadline. The contract verifies it and installs the next key.</div>
          </div>
          <div className="ministats">
            <div><span>Vaults created</span><b className="num">{live && s ? s.vaults : "—"}</b></div>
            <div><span>Paid to vault holders</span><b className="num">{live && s ? fmtValue(s.toHolders, data.nativeUsd) : "—"}</b></div>
            <div><span>Rewards-mode tokens</span><b className="num">{live && data ? rewardsTokens : "—"}</b></div>
          </div>
        </div>
        <VaultPanel />
      </div>
    </section>
  );
}
