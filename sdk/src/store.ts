/**
 * Garde-fou « une clé = une signature ».
 *
 * Une clé WOTS+ qui signe deux messages différents n'est plus sûre. Avant de signer, on note
 * (localStorage dans le navigateur) quel message la clé a signé :
 *   - même message redemandé  -> on rend la signature déjà produite (renvoi d'une transaction) ;
 *   - message différent       -> refus.
 * La signature étant déterministe, rejouer donne exactement les mêmes octets.
 *
 * Limite connue : ce registre est local à ce navigateur. Les contrats, eux, refusent toujours
 * une clé déjà consommée ; le risque restant est de signer deux messages différents avec la même
 * clé depuis deux navigateurs sans que le premier ait été envoyé.
 */
import type { Hex } from "viem";

export type SignedRecord = { digest: Hex; signature: Hex; label: string; at: number };
export type KV = { getItem(k: string): string | null; setItem(k: string, v: string): void };

const PREFIX = "pqlaunch:signed:";

/** Emplacement d'une feuille d'identité. */
export const leafSlot = (root: Hex, leaf: number) => `leaf:${root.toLowerCase()}:${leaf}`;
/** Emplacement d'une clé autonome (vault, pool) : contrat + famille + indice. */
export const keySlot = (scope: string, domain: string, index: number | bigint) => `key:${scope.toLowerCase()}:${domain}:${index}`;

export function getSigned(kv: KV, slot: string): SignedRecord | null {
  try {
    const raw = kv.getItem(PREFIX + slot);
    return raw ? (JSON.parse(raw) as SignedRecord) : null;
  } catch {
    return null;
  }
}

export class KeyAlreadyUsedError extends Error {
  constructor(public record: SignedRecord) {
    super("This one-time key has already signed a different message. Signing again would expose the key.");
  }
}

/** Signe `digest` avec la clé de l'emplacement `slot`, en refusant toute seconde signature différente. */
export function signOnce(kv: KV, slot: string, digest: Hex, label: string, signFn: () => Hex): Hex {
  const prev = getSigned(kv, slot);
  if (prev) {
    if (prev.digest.toLowerCase() === digest.toLowerCase()) return prev.signature;
    throw new KeyAlreadyUsedError(prev);
  }
  const signature = signFn();
  // On écrit AVANT de rendre la signature : si l'écriture échoue, rien ne sort.
  kv.setItem(PREFIX + slot, JSON.stringify({ digest, signature, label, at: Date.now() } satisfies SignedRecord));
  if (getSigned(kv, slot)?.digest !== digest) throw new Error("Could not record the signature locally; refusing to sign.");
  return signature;
}

/**
 * Première feuille utilisable : ni consommée on-chain (`usedBitmap`), ni déjà engagée localement
 * sur un autre message. La dernière feuille (255) est réservée à la rotation.
 */
export function pickLeaf(kv: KV, root: Hex, usedBitmap: bigint, digestFor?: (leaf: number) => Hex): number {
  for (let leaf = 0; leaf < 255; leaf++) {
    if ((usedBitmap >> BigInt(leaf)) & 1n) continue;
    const prev = getSigned(kv, leafSlot(root, leaf));
    if (!prev) return leaf;
    if (digestFor && prev.digest.toLowerCase() === digestFor(leaf).toLowerCase()) return leaf;
  }
  throw new Error("No one-time key left in this identity. Rotate to a new tree.");
}
