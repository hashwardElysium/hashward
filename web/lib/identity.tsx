"use client";
/**
 * The post-quantum identity of the connected wallet, held in memory only.
 *
 * Secrets (wallet derivation signature, passphrase, skSeed) never reach localStorage, the network
 * or the console. Only public data is cached: the 256 public leaves of the tree, so a reload does
 * not rebuild them; the cache is checked against freshly derived leaves before it is trusted.
 * Every signature goes through `signOnce` (sdk/store.ts): one key, one message.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { bytesToHex, hexToBytes, type Address, type Hex } from "viem";
import { useAccount, useSignMessage } from "wagmi";
import { registryAbi } from "@pq/abis";
import * as D from "@pq/digests";
import { derivationMessage, deriveSeeds, pqAddress, subKeyHash, subKeySign, type Identity, type KeyDomainId, type Seeds } from "@pq/identity";
import { keySlot, leafSlot, signOnce } from "@pq/store";
import { pubKeyHash } from "@pq/wots";
import { LEAVES, buildTree, leafSkSeed, sign as xmssSign, treeFromLeaves } from "@pq/xmss";
import { C, cfg, derivationDomain, live } from "./config";
import { errText } from "./format";
import { publicClient } from "./wagmi";

type Phase = "idle" | "signing" | "deriving" | "building" | "error";

type Ctx = {
  /** Identity derived for the connected wallet, or null. */
  identity: Identity | null;
  rootHex: Hex | null;
  pubSeedHex: Hex | null;
  phase: Phase;
  /** Leaves computed so far (0..256). */
  progress: number;
  error: string | null;
  derive: (passphrase: string) => Promise<void>;
  forget: () => void;
  /** Signs `payload` for `consumer` with identity leaf `leaf` (one message per leaf). */
  signLeaf: (consumer: Address, leaf: number, payload: Hex, label: string) => Hex;
  subHash: (domain: KeyDomainId, index: number) => Hex;
  /** Signs `digest` with the standalone key `index` of `domain` (one message per key). */
  subSign: (scope: string, domain: KeyDomainId, index: number, digest: Hex, label: string) => Hex;
};

const IdentityCtx = createContext<Ctx | null>(null);

const cacheKey = (wallet: string) => `pq:tree:${cfg.chainId}:${wallet.toLowerCase()}`;
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

function readCache(wallet: string, seeds: Seeds): Uint8Array[] | null {
  try {
    const raw = window.localStorage.getItem(cacheKey(wallet));
    if (!raw) return null;
    const j = JSON.parse(raw) as { pubSeed: string; leaves: string };
    if (j.pubSeed !== bytesToHex(seeds.pubSeed)) return null;
    const all = hexToBytes(j.leaves as Hex);
    if (all.length !== 32 * LEAVES) return null;
    const leaves = Array.from({ length: LEAVES }, (_, i) => all.slice(32 * i, 32 * i + 32));
    // trust the cache only if freshly derived leaves match: leaf 0 and one random leaf
    const probe = 1 + Math.floor(Math.random() * (LEAVES - 1));
    for (const i of [0, probe]) {
      if (!sameBytes(pubKeyHash(leafSkSeed(seeds.skSeed, i), seeds.pubSeed, i), leaves[i])) return null;
    }
    return leaves;
  } catch {
    return null;
  }
}

function writeCache(wallet: string, seeds: Seeds, leaves: Uint8Array[]) {
  try {
    const all = new Uint8Array(32 * LEAVES);
    leaves.forEach((l, i) => all.set(l, 32 * i));
    // public data only: the public seed and the 256 public leaves
    window.localStorage.setItem(cacheKey(wallet), JSON.stringify({ pubSeed: bytesToHex(seeds.pubSeed), leaves: bytesToHex(all) }));
  } catch {}
}

function buildInWorker(seeds: Seeds, onProgress: (n: number) => void): Promise<Uint8Array[]> {
  return new Promise((resolve, reject) => {
    let w: Worker;
    try {
      w = new Worker(new URL("../workers/tree.worker.ts", import.meta.url));
    } catch (e) {
      reject(e);
      return;
    }
    w.onmessage = (ev: MessageEvent<{ done?: number; leaves?: Uint8Array }>) => {
      if (ev.data.done) onProgress(ev.data.done);
      if (ev.data.leaves) {
        const all = ev.data.leaves;
        w.terminate();
        resolve(Array.from({ length: LEAVES }, (_, i) => all.slice(32 * i, 32 * i + 32)));
      }
    };
    w.onerror = (ev) => {
      w.terminate();
      reject(new Error(ev.message || "worker failed"));
    };
    w.postMessage({ skSeed: seeds.skSeed, pubSeed: seeds.pubSeed });
  });
}

export function IdentityProvider({ children }: { children: ReactNode }) {
  const { address } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [held, setHeld] = useState<{ wallet: string; id: Identity } | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0);

  // another account (or a disconnect) drops the identity from memory
  useEffect(() => {
    if (held && held.wallet !== address?.toLowerCase()) {
      setHeld(null);
      setPhase("idle");
      setProgress(0);
    }
  }, [address, held]);

  const derive = useCallback(
    async (passphrase: string) => {
      if (!address) return;
      const mine = ++run.current;
      const wallet = address;
      setError(null);
      setProgress(0);
      try {
        setPhase("signing");
        const sig = hexToBytes(await signMessageAsync({ message: derivationMessage(wallet, derivationDomain(), cfg.chainId) }));
        setPhase("deriving");
        await new Promise((r) => setTimeout(r, 30)); // let the UI paint before scrypt
        const seeds = deriveSeeds(sig, wallet, passphrase || undefined);
        let leaves = readCache(wallet, seeds);
        if (leaves) {
          setProgress(LEAVES);
        } else {
          setPhase("building");
          try {
            leaves = await buildInWorker(seeds, (n) => run.current === mine && setProgress(n));
          } catch {
            leaves = (await buildTree(seeds.skSeed, seeds.pubSeed, (n) => run.current === mine && setProgress(n))).levels[0];
          }
          writeCache(wallet, seeds, leaves);
        }
        if (run.current !== mine) return;
        const tree = treeFromLeaves(seeds.pubSeed, leaves);
        setProgress(LEAVES);
        setHeld({ wallet: wallet.toLowerCase(), id: { ...seeds, tree, root: tree.root, address: pqAddress(seeds.pubSeed, tree.root), hardened: Boolean(passphrase) } });
        setPhase("idle");
      } catch (e) {
        if (run.current !== mine) return;
        setError(errText(e));
        setPhase("error");
      }
    },
    [address, signMessageAsync],
  );

  const forget = useCallback(() => {
    run.current++;
    setHeld(null);
    setPhase("idle");
    setProgress(0);
    setError(null);
  }, []);

  const identity = held && held.wallet === address?.toLowerCase() ? held.id : null;

  const value = useMemo<Ctx>(() => {
    const rootHex = identity ? bytesToHex(identity.root) : null;
    const need = () => {
      if (!identity || !address || !rootHex) throw new Error("Derive your keys first.");
      return identity;
    };
    return {
      identity,
      rootHex,
      pubSeedHex: identity ? bytesToHex(identity.pubSeed) : null,
      phase,
      progress,
      error,
      derive,
      forget,
      signLeaf(consumer, leaf, payload, label) {
        const id = need();
        const digest = D.messageDigest({ chainId: BigInt(cfg.chainId), registry: C.registry, consumer, account: address as Address, root: rootHex as Hex, leaf, payload });
        return signOnce(window.localStorage, leafSlot(rootHex as Hex, leaf), digest, label, () => bytesToHex(xmssSign(id.skSeed, id.tree, leaf, hexToBytes(digest))));
      },
      subHash(domain, index) {
        return bytesToHex(subKeyHash(need(), domain, index));
      },
      subSign(scope, domain, index, digest, label) {
        const id = need();
        return signOnce(window.localStorage, keySlot(`${cfg.chainId}:${scope}`, domain, index), digest, label, () => bytesToHex(subKeySign(id, domain, index, hexToBytes(digest))));
      },
    };
  }, [identity, address, phase, progress, error, derive, forget]);

  return <IdentityCtx.Provider value={value}>{children}</IdentityCtx.Provider>;
}

export function useIdentity(): Ctx {
  const c = useContext(IdentityCtx);
  if (!c) throw new Error("IdentityProvider missing");
  return c;
}

export type ChainIdentity = { pubSeed: Hex; root: Hex; registeredAt: number; generation: number; used: bigint } | null;

/** The identity registered on-chain for `account` (null when none). */
export function useChainIdentity(account: string | undefined) {
  return useQuery({
    queryKey: ["chainIdentity", account?.toLowerCase()],
    enabled: live && Boolean(account),
    refetchInterval: 15000,
    queryFn: async (): Promise<ChainIdentity> => {
      const r = await publicClient.readContract({ address: C.registry, abi: registryAbi, functionName: "identityOf", args: [account as Address] });
      if (BigInt(r[1]) === 0n) return null;
      const used = await publicClient.readContract({ address: C.registry, abi: registryAbi, functionName: "usedLeaves", args: [r[1]] });
      return { pubSeed: r[0], root: r[1], registeredAt: Number(r[2]), generation: Number(r[3]), used };
    },
  });
}

export const usedCount = (bitmap: bigint) => {
  let n = 0;
  for (let b = bitmap; b > 0n; b >>= 1n) if (b & 1n) n++;
  return n;
};
