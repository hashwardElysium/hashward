import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { keccak_256 } from "@noble/hashes/sha3";
import { bytesToHex, hexToBytes, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { KeyDomain, derivationMessage, deriveSeeds, pqAddress, subKeyHash, subKeySign } from "./identity";
import { keccak256 } from "./keccak";
import { openSeal, sealDetails } from "./seal";
import { KeyAlreadyUsedError, leafSlot, pickLeaf, signOnce, type KV } from "./store";
import * as wots from "./wots";
import { authPath, leafSkSeed, rootFromSig, sign, treeFromLeaves, verify } from "./xmss";

const read = (f: string) => JSON.parse(readFileSync(resolve(__dirname, "../../test/vectors/" + f), "utf8"));
const memKv = (): KV => {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
};

describe("keccak (single-block fast path)", () => {
  it("matches @noble/hashes for every length 0..135 and falls back above", () => {
    for (let len = 0; len <= 200; len++) {
      const b = new Uint8Array(len).map((_, i) => (i * 131 + len * 7) & 0xff);
      expect(bytesToHex(keccak256(b))).toBe(bytesToHex(keccak_256(b)));
    }
  });
});

describe("WOTS+ standalone keys", () => {
  const v = read("wots.json") as Record<string, Hex[]>;
  it("reproduces the shared vectors (same file as the Solidity tests)", () => {
    v.messages.forEach((m, i) => {
      const sk = hexToBytes(v.skSeeds[i]);
      const pub = hexToBytes(v.pubSeeds[i]);
      expect(bytesToHex(wots.pubKeyHash(sk, pub))).toBe(v.pubKeyHashes[i]);
      expect(bytesToHex(wots.sign(sk, pub, hexToBytes(m)))).toBe(v.signatures[i]);
      expect(wots.verify(hexToBytes(v.pubKeyHashes[i]), hexToBytes(m), hexToBytes(v.signatures[i]))).toBe(true);
    });
  });
  it("rejects another message and a flipped bit", () => {
    const sig = hexToBytes(v.signatures[5]);
    const pk = hexToBytes(v.pubKeyHashes[5]);
    expect(wots.verify(pk, hexToBytes(v.messages[6]), sig)).toBe(false);
    sig[100] ^= 1;
    expect(wots.verify(pk, hexToBytes(v.messages[5]), sig)).toBe(false);
  });
});

describe("XMSS identities", () => {
  const ids = read("xmss.json").identities as {
    skSeed: Hex; pubSeed: Hex; root: Hex; leaves: Hex[]; sigLeaves: number[]; messages: Hex[]; signatures: Hex[];
  }[];
  const id = ids[0];
  const pubSeed = hexToBytes(id.pubSeed);
  const skSeed = hexToBytes(id.skSeed);
  const tree = treeFromLeaves(pubSeed, id.leaves.map((l) => hexToBytes(l)));

  it("rebuilds the root from the leaves, and a leaf from its secret", () => {
    expect(bytesToHex(tree.root)).toBe(id.root);
    for (const i of [0, 77, 255]) expect(bytesToHex(wots.pubKeyHash(leafSkSeed(skSeed, i), pubSeed, i))).toBe(id.leaves[i]);
    expect(authPath(tree, 5)).toHaveLength(8);
  });
  it("reproduces the shared signatures and verifies them", () => {
    id.sigLeaves.forEach((leaf, i) => {
      const m = hexToBytes(id.messages[i]);
      expect(bytesToHex(sign(skSeed, tree, leaf, m))).toBe(id.signatures[i]);
      expect(verify(tree.root, pubSeed, leaf, m, hexToBytes(id.signatures[i]))).toBe(true);
    });
  });
  it("rejects another message, another leaf index, another identity, a flipped bit", () => {
    const m = hexToBytes(id.messages[2]);
    const sig = hexToBytes(id.signatures[2]);
    expect(verify(tree.root, pubSeed, 77, hexToBytes(id.messages[1]), sig)).toBe(false);
    expect(verify(tree.root, pubSeed, 76, m, sig)).toBe(false);
    expect(verify(hexToBytes(ids[1].root), hexToBytes(ids[1].pubSeed), 77, m, sig)).toBe(false);
    sig[2200] ^= 0x80; // dans le chemin d'authentification
    expect(verify(tree.root, pubSeed, 77, m, sig)).toBe(false);
    expect(() => rootFromSig(m, pubSeed, 77, sig.slice(1))).toThrow();
  });
});

describe("identity derivation", () => {
  const sig = new Uint8Array(65).fill(7);
  const w = "0xAbCd000000000000000000000000000000000001";
  it("is deterministic, wallet-bound and case-insensitive on the address", () => {
    const a = deriveSeeds(sig, w);
    expect(bytesToHex(deriveSeeds(sig, w.toLowerCase()).skSeed)).toBe(bytesToHex(a.skSeed));
    expect(bytesToHex(a.skSeed)).not.toBe(bytesToHex(a.pubSeed));
    expect(bytesToHex(deriveSeeds(sig, "0x" + "11".repeat(20)).skSeed)).not.toBe(bytesToHex(a.skSeed));
    expect(derivationMessage(w, "example.xyz", 99901)).toContain("Chain: 99901");
  });
  it("a passphrase gives a different identity", () => {
    const a = deriveSeeds(sig, w);
    const b = deriveSeeds(sig, w, "hunter2");
    expect(bytesToHex(b.skSeed)).not.toBe(bytesToHex(a.skSeed));
    expect(bytesToHex(deriveSeeds(sig, w, "hunter2").skSeed)).toBe(bytesToHex(b.skSeed));
  }, 30_000);
  it("sub-keys are independent per domain and index, and sign", () => {
    const s = deriveSeeds(sig, w);
    const h = (d: Parameters<typeof subKeyHash>[1], i: number) => bytesToHex(subKeyHash(s, d, i));
    const all = [h(KeyDomain.VaultMain, 0), h(KeyDomain.VaultMain, 1), h(KeyDomain.VaultRecovery, 0), h(KeyDomain.Pool, 0)];
    expect(new Set(all).size).toBe(4);
    const m = new Uint8Array(32).fill(9);
    expect(wots.verify(subKeyHash(s, KeyDomain.Pool, 3), m, subKeySign(s, KeyDomain.Pool, 3, m))).toBe(true);
    expect(pqAddress(s.pubSeed, new Uint8Array(32))).toMatch(/^pq1[1-9A-HJ-NP-Za-km-z]+$/);
  });
});

describe("one key, one signature", () => {
  it("replays the same message, refuses another one", () => {
    const kv = memKv();
    let calls = 0;
    const f = () => (calls++, "0xaa" as Hex);
    expect(signOnce(kv, leafSlot("0x01", 3), "0x11", "a", f)).toBe("0xaa");
    expect(signOnce(kv, leafSlot("0x01", 3), "0x11", "a", f)).toBe("0xaa");
    expect(calls).toBe(1);
    expect(() => signOnce(kv, leafSlot("0x01", 3), "0x22", "b", f)).toThrow(KeyAlreadyUsedError);
  });
  it("refuses to sign when the record cannot be written", () => {
    const kv: KV = { getItem: () => null, setItem: () => {} };
    expect(() => signOnce(kv, "x", "0x11", "a", () => "0xaa")).toThrow(/refusing to sign/);
  });
  it("pickLeaf skips consumed and locally committed leaves, keeps 255 for rotation", () => {
    const kv = memKv();
    expect(pickLeaf(kv, "0x01", 0b111n)).toBe(3);
    signOnce(kv, leafSlot("0x01", 3), "0x11", "a", () => "0xaa");
    expect(pickLeaf(kv, "0x01", 0b111n)).toBe(4);
    expect(pickLeaf(kv, "0x01", 0b111n, () => "0x11")).toBe(3); // même message : on rejoue
    expect(() => pickLeaf(kv, "0x02", (1n << 255n) - 1n)).toThrow(/Rotate/);
  });
});

describe("sealed launch", () => {
  it("opens with the right key only", async () => {
    const d = { token: "0x01", name: "A", symbol: "A", uri: "ipfs://x", quote: "0x00", flags: 2, fee: 10000 };
    const s = await sealDetails(d);
    expect(await openSeal(s.ciphertext, s.key)).toEqual(d);
    await expect(openSeal(s.ciphertext, ("0x" + "00".repeat(32)) as Hex)).rejects.toThrow();
  });
});
