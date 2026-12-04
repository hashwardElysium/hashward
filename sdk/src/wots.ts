/**
 * WOTS+ (RFC 8391 §3.1) avec keccak256 — implémentation de référence.
 * Doit rester strictement identique à contracts/lib/WOTSPlus.sol (mêmes vecteurs de test).
 *
 *   n = 32, w = 16, len1 = 64, len2 = 3, len = 67
 *   F(KEY, M)   = keccak256(toByte(0, 32) || KEY || M)
 *   PRF(KEY, M) = keccak256(toByte(3, 32) || KEY || M)
 *   pubKeyHash  = keccak256(SEED || pk_0 … pk_66)
 *
 * Deux usages :
 *   - clé autonome (vault, pool) : signature = SEED || sig_0 … sig_66 (2176 octets), adresse OTS 0 ;
 *   - feuille d'une identité (xmss.ts) : même calcul avec l'adresse OTS = numéro de la feuille,
 *     le SEED étant celui de l'identité.
 */
import { keccak256 as keccak_256 } from "./keccak";

export const N = 32;
export const W = 16;
export const LEN = 67;
export const SIGNATURE_LENGTH = N * (LEN + 1);
export const CHAINS_LENGTH = N * LEN;

export const PAD_F = 0;
export const PAD_H = 1;
export const PAD_PRF = 3;

export function hashPad(pad: number, key: Uint8Array, m: Uint8Array): Uint8Array {
  const buf = new Uint8Array(64 + m.length);
  buf[31] = pad;
  buf.set(key, 32);
  buf.set(m, 64);
  return keccak_256(buf);
}

/** Adresse (RFC 8391 §2.5) : 8 mots de 32 bits, poids fort d'abord. */
export function adrs(words: { type?: number; ots?: number; a?: number; b?: number; km?: number }): Uint8Array {
  const out = new Uint8Array(32);
  const v = new DataView(out.buffer);
  v.setUint32(12, words.type ?? 0);
  v.setUint32(16, words.ots ?? 0);
  v.setUint32(20, words.a ?? 0);
  v.setUint32(24, words.b ?? 0);
  v.setUint32(28, words.km ?? 0);
  return out;
}

export function toByte32(x: number): Uint8Array {
  const a = new Uint8Array(32);
  new DataView(a.buffer).setUint32(28, x);
  return a;
}

function check32(b: Uint8Array, name: string) {
  if (!(b instanceof Uint8Array) || b.length !== N) throw new Error(`${name} must be 32 bytes`);
}

/** RFC 8391 algorithme 2 : `steps` pas de chaîne à partir de l'indice `start`. */
export function chain(x: Uint8Array, start: number, steps: number, seed: Uint8Array, chainIdx: number, ots = 0): Uint8Array {
  if (start + steps > W - 1) throw new Error("chain out of range");
  let v = x;
  for (let j = start; j < start + steps; j++) {
    const key = hashPad(PAD_PRF, seed, adrs({ ots, a: chainIdx, b: j, km: 0 }));
    const bm = hashPad(PAD_PRF, seed, adrs({ ots, a: chainIdx, b: j, km: 1 }));
    const masked = new Uint8Array(N);
    for (let k = 0; k < N; k++) masked[k] = v[k] ^ bm[k];
    v = hashPad(PAD_F, key, masked);
  }
  return v;
}

/** 64 chiffres base 16 du message + 3 chiffres de somme de contrôle (RFC 8391 algorithme 5). */
export function digits(messageHash: Uint8Array): number[] {
  check32(messageHash, "messageHash");
  const d: number[] = [];
  let csum = 0;
  for (let i = 0; i < N; i++) {
    const hi = messageHash[i] >> 4;
    const lo = messageHash[i] & 0xf;
    d.push(hi, lo);
    csum += 2 * (W - 1) - hi - lo;
  }
  d.push((csum >> 8) & 0xf, (csum >> 4) & 0xf, csum & 0xf);
  return d;
}

/** Élément i de la clé secrète, dérivé pseudo-aléatoirement de skSeed (RFC 8391 §3.1.7). */
function secretElement(skSeed: Uint8Array, i: number): Uint8Array {
  return hashPad(PAD_PRF, skSeed, toByte32(i));
}

function commit(seed: Uint8Array, pk: Uint8Array[]): Uint8Array {
  const buf = new Uint8Array(SIGNATURE_LENGTH);
  buf.set(seed, 0);
  pk.forEach((p, i) => buf.set(p, N * (i + 1)));
  return keccak_256(buf);
}

/** Engagement de clé publique pour la paire (skSeed, pubSeed). */
export function pubKeyHash(skSeed: Uint8Array, pubSeed: Uint8Array, ots = 0): Uint8Array {
  check32(skSeed, "skSeed");
  check32(pubSeed, "pubSeed");
  const pk: Uint8Array[] = [];
  for (let i = 0; i < LEN; i++) pk.push(chain(secretElement(skSeed, i), 0, W - 1, pubSeed, i, ots));
  return commit(pubSeed, pk);
}

/** Les 67 éléments de signature (2144 octets), sans le SEED. */
export function signChains(skSeed: Uint8Array, pubSeed: Uint8Array, messageHash: Uint8Array, ots = 0): Uint8Array {
  check32(skSeed, "skSeed");
  check32(pubSeed, "pubSeed");
  const d = digits(messageHash);
  const sig = new Uint8Array(CHAINS_LENGTH);
  for (let i = 0; i < LEN; i++) sig.set(chain(secretElement(skSeed, i), 0, d[i], pubSeed, i, ots), N * i);
  return sig;
}

/** Signature autonome SEED || sig_0 … sig_66. UNE clé (skSeed) ne doit signer qu'UN seul message. */
export function sign(skSeed: Uint8Array, pubSeed: Uint8Array, messageHash: Uint8Array): Uint8Array {
  const sig = new Uint8Array(SIGNATURE_LENGTH);
  sig.set(pubSeed, 0);
  sig.set(signChains(skSeed, pubSeed, messageHash, 0), N);
  return sig;
}

/** RFC 8391 algorithme 6 : engagement de clé publique recalculé depuis les 67 éléments. */
export function pkHashFromChains(messageHash: Uint8Array, seed: Uint8Array, chains: Uint8Array, ots = 0): Uint8Array {
  if (chains.length !== CHAINS_LENGTH) throw new Error("invalid signature length");
  const d = digits(messageHash);
  const pk: Uint8Array[] = [];
  for (let i = 0; i < LEN; i++) pk.push(chain(chains.slice(N * i, N * (i + 1)), d[i], W - 1 - d[i], seed, i, ots));
  return commit(seed, pk);
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** Vérifie une signature autonome. */
export function verify(expectedPubKeyHash: Uint8Array, messageHash: Uint8Array, sig: Uint8Array): boolean {
  if (sig.length !== SIGNATURE_LENGTH) return false;
  return equalBytes(pkHashFromChains(messageHash, sig.slice(0, N), sig.slice(N), 0), expectedPubKeyHash);
}
