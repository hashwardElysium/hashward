"use client";
import { useCallback, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Abi, Address, Hex, TransactionReceipt } from "viem";
import { useAccount, useSendTransaction, useSwitchChain, useWriteContract } from "wagmi";
import { cfg, live } from "./config";
import { errText } from "./format";
import type { StateView, TokenDetail, WalletView } from "./types";
import { publicClient } from "./wagmi";

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error(`${r.status}`);
  return (await r.json()) as T;
}

export function useStateData() {
  return useQuery({ queryKey: ["state"], queryFn: () => getJson<StateView>("/api/state"), refetchInterval: live ? 6000 : false, staleTime: 3000 });
}

export function useTokenData(address: string | undefined) {
  return useQuery({ queryKey: ["token", address?.toLowerCase()], queryFn: () => getJson<TokenDetail>(`/api/token/${address}`), enabled: live && Boolean(address), refetchInterval: 6000, retry: 1 });
}

export function useWalletData(address: string | undefined) {
  return useQuery({ queryKey: ["wallet", address?.toLowerCase()], queryFn: () => getJson<WalletView>(`/api/wallet/${address}`), enabled: live && Boolean(address), refetchInterval: 10000, retry: 1 });
}

export type WriteReq = { address: Address; abi: Abi | readonly unknown[]; functionName: string; args?: readonly unknown[]; value?: bigint; gas?: bigint };

/** Sends transactions with the connected wallet on the configured chain and waits for the receipt. */
export function useSend() {
  const { chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const { sendTransactionAsync } = useSendTransaction();
  const qc = useQueryClient();

  const ensureChain = useCallback(async () => {
    if (chainId !== cfg.chainId) await switchChainAsync({ chainId: cfg.chainId });
  }, [chainId, switchChainAsync]);

  const settle = useCallback(
    async (hash: Hex): Promise<TransactionReceipt> => {
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("Transaction reverted.");
      void qc.invalidateQueries();
      return receipt;
    },
    [qc],
  );

  const write = useCallback(
    async (req: WriteReq) => {
      await ensureChain();
      return settle(await writeContractAsync({ ...req, chainId: cfg.chainId } as never));
    },
    [ensureChain, settle, writeContractAsync],
  );

  const transfer = useCallback(
    async (to: Address, value: bigint) => {
      await ensureChain();
      return settle(await sendTransactionAsync({ to, value, chainId: cfg.chainId }));
    },
    [ensureChain, settle, sendTransactionAsync],
  );

  return { write, transfer };
}

/** One user action at a time, with its busy / error / done state. */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const run = useCallback(async (label: string, fn: () => Promise<string | void>) => {
    setBusy(label);
    setError(null);
    setDone(null);
    try {
      const r = await fn();
      setDone(typeof r === "string" ? r : "Done.");
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  }, []);
  const reset = useCallback(() => {
    setError(null);
    setDone(null);
  }, []);
  return { busy, error, done, run, reset };
}

/** Seconds clock for relative times; starts after mount to keep server and client markup identical. */
export function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now() / 1000);
    const t = setInterval(() => setNow(Date.now() / 1000), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function useMounted() {
  const [m, setM] = useState(false);
  useEffect(() => setM(true), []);
  return m;
}
