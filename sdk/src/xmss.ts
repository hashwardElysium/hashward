/**
 * Arbre de Merkle de 256 clés WOTS+ à usage unique (RFC 8391 §4.1, keccak256).
 * Doit rester strictement identique à contracts/lib/XMSS.sol.
 *
 *   feuille i = pubKeyHash de la clé WOTS+ numéro i (adresse OTS = i, SEED de l'identité)
 *   nœud      = H(KEY, (gauche XOR BM0) || (droite XOR BM1))      (RAND_HASH, algorithme 7)
 *   signature = sig_0 … sig_66 || auth_0 … auth_7                 (2400 octets)
 */
import { CHAINS_LENGTH, N, PAD_H, PAD_PRF, adrs, equalBytes, hashPad, pkHashFromChains, pubKeyHash, signChains } from "./wots";

export const HEIGHT = 8;
export const LEAVES = 1 << HEIGHT;
export const XMSS_SIGNATURE_LENGTH = CHAINS_LENGTH + N * HEIGHT;
/** Dernière feuille, gardée pour signer la rotation vers un nouvel arbre. */
export const ROTATION_LEAF = LEAVES - 1;

/** Graine secrète de la feuille i (dérivation pseudo-aléatoire, RFC 8391 §3.1.7). */
export function leafSkSeed(skSeed: Uint8Array, leaf: number): Uint8Array {
  return hashPad(PAD_PRF, skSeed, adrs({ ots: leaf }));
}

/** Nœud de hauteur k + 1 et d'indice `index` à partir de ses deux enfants de hauteur k. */
export function randHash(left: Uint8Array, right: Uint8Array, seed: Uint8Array, k: number, index: number): Uint8Array {
  const key = hashPad(PAD_PRF, seed, adrs({ type: 2, a: k, b: index, km: 0 }));
  const bm0 = hashPad(PAD_PRF, seed, adrs({ type: 2, a: k, b: index, km: 1 }));
  const bm1 = hashPad(PAD_PRF, seed, adrs({ type: 2, a: k, b: index, km: 2 }));
  const m = new Uint8Array(2 * N);
  for (let i = 0; i < N; i++) {
    m[i] = left[i] ^ bm0[i];
    m[N + i] = right[i] ^ bm1[i];
  }
  return hashPad(PAD_H, key, m);
}

export type Tree = { pubSeed: Uint8Array; root: Uint8Array; levels: Uint8Array[][] };

/** Construit l'arbre à partir de ses 256 feuilles. */
export function treeFromLeaves(pubSeed: Uint8Array, leaves: Uint8Array[]): Tree {
  if (leaves.length !== LEAVES) throw new Error("expected 256 leaves");
  const levels: Uint8Array[][] = [leaves];
  for (let k = 0; k < HEIGHT; k++) {
    const prev = levels[k];
    const next: Uint8Array[] = [];
    for (let j = 0; j < prev.length / 2; j++) next.push(randHash(prev[2 * j], prev[2 * j + 1], pubSeed, k, j));
    levels.push(next);
  }
  return { pubSeed, root: levels[HEIGHT][0], levels };
}

/**
 * Génère les 256 clés et l'arbre (~770 000 hachages, de l'ordre de la seconde).
 * `onProgress` reçoit le nombre de feuilles calculées ; la fonction rend la main au navigateur
 * toutes les 16 feuilles.
 */
export async function buildTree(skSeed: Uint8Array, pubSeed: Uint8Array, onProgress?: (done: number) => void): Promise<Tree> {
  const leaves: Uint8Array[] = [];
  for (let i = 0; i < LEAVES; i++) {
    leaves.push(pubKeyHash(leafSkSeed(skSeed, i), pubSeed, i));
    if ((i & 15) === 15) {
      onProgress?.(i + 1);
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  return treeFromLeaves(pubSeed, leaves);
}

export function buildTreeSync(skSeed: Uint8Array, pubSeed: Uint8Array): Tree {
  const leaves: Uint8Array[] = [];
  for (let i = 0; i < LEAVES; i++) leaves.push(pubKeyHash(leafSkSeed(skSeed, i), pubSeed, i));
  return treeFromLeaves(pubSeed, leaves);
}

export function authPath(tree: Tree, leaf: number): Uint8Array[] {
  const path: Uint8Array[] = [];
  for (let k = 0; k < HEIGHT; k++) path.push(tree.levels[k][(leaf >> k) ^ 1]);
  return path;
}

/** Signe `messageHash` avec la feuille `leaf`. UNE feuille ne doit signer qu'UN seul message. */
export function sign(skSeed: Uint8Array, tree: Tree, leaf: number, messageHash: Uint8Array): Uint8Array {
  if (!Number.isInteger(leaf) || leaf < 0 || leaf >= LEAVES) throw new Error("invalid leaf");
  const sig = new Uint8Array(XMSS_SIGNATURE_LENGTH);
  sig.set(signChains(leafSkSeed(skSeed, leaf), tree.pubSeed, messageHash, leaf), 0);
  authPath(tree, leaf).forEach((a, k) => sig.set(a, CHAINS_LENGTH + N * k));
  return sig;
}

/** RFC 8391 algorithme 13 : racine recalculée depuis une signature. */
export function rootFromSig(messageHash: Uint8Array, pubSeed: Uint8Array, leaf: number, sig: Uint8Array): Uint8Array {
  if (sig.length !== XMSS_SIGNATURE_LENGTH) throw new Error("invalid signature length");
  let node = pkHashFromChains(messageHash, pubSeed, sig.slice(0, CHAINS_LENGTH), leaf);
  for (let k = 0; k < HEIGHT; k++) {
    const sibling = sig.slice(CHAINS_LENGTH + N * k, CHAINS_LENGTH + N * (k + 1));
    const index = leaf >> (k + 1);
    node = (leaf >> k) & 1 ? randHash(sibling, node, pubSeed, k, index) : randHash(node, sibling, pubSeed, k, index);
  }
  return node;
}

export function verify(root: Uint8Array, pubSeed: Uint8Array, leaf: number, messageHash: Uint8Array, sig: Uint8Array): boolean {
  if (sig.length !== XMSS_SIGNATURE_LENGTH || leaf < 0 || leaf >= LEAVES) return false;
  return equalBytes(rootFromSig(messageHash, pubSeed, leaf, sig), root);
}
