/**
 * Identité post-quantique dérivée d'un wallet, sans nouvelle phrase secrète.
 *
 *   1. le wallet signe un message fixe (personal_sign) ;
 *   2. un mot de passe optionnel est étiré par scrypt et mélangé : de l'entropie que la courbe
 *      ne voit jamais (identité « durcie ») ;
 *   3. HKDF-SHA256 en tire skSeed (secret) et pubSeed (public) ;
 *   4. skSeed donne 256 clés WOTS+ dont l'arbre de Merkle a pour racine la clé publique.
 *
 * Tout se passe dans le navigateur. Les secrets ne vivent qu'en mémoire.
 *
 * Limites à connaître :
 *   - la dérivation suppose que le wallet signe de façon déterministe (RFC 6979 : MetaMask, Rabby,
 *     Ledger, Trezor…). Un wallet qui signe avec un aléa donnerait une autre identité à chaque
 *     fois : `sameRoot` sert à le détecter face à la racine enregistrée on-chain ;
 *   - une identité sans mot de passe peut être re-dérivée par quiconque détient la clé du
 *     wallet, donc par un attaquant qui casserait la courbe. Le mot de passe ferme cette porte.
 */
import { hkdf } from "@noble/hashes/hkdf";
import { scrypt } from "@noble/hashes/scrypt";
import { sha256 } from "@noble/hashes/sha2";
import { keccak_256 } from "@noble/hashes/sha3";
import { pubKeyHash, sign as wotsSign } from "./wots";
import { buildTree, type Tree } from "./xmss";

const enc = new TextEncoder();
const HKDF_SALT = enc.encode("pqlaunch/identity/v1");

export type Seeds = { skSeed: Uint8Array; pubSeed: Uint8Array };
export type Identity = Seeds & { tree: Tree; root: Uint8Array; address: string; hardened: boolean };

/** Message exact que le wallet signe. `domain` = nom de domaine du site, `chainId` = chaîne visée. */
export function derivationMessage(wallet: string, domain: string, chainId: number): string {
  return [
    `${domain} — Post-Quantum Identity Derivation v1`,
    "",
    "Signing this message derives your hash-based (WOTS+/XMSS) keys locally in your browser.",
    "It is not a transaction and costs nothing.",
    "Never sign this exact message on any other site.",
    "",
    `Wallet: ${wallet.toLowerCase()}`,
    `Domain: ${domain}`,
    `Chain: ${chainId}`,
    "Version: 1",
  ].join("\n");
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Graines de l'identité depuis la signature du wallet (65 octets) et un mot de passe optionnel. */
export function deriveSeeds(walletSignature: Uint8Array, wallet: string, passphrase?: string): Seeds {
  if (walletSignature.length < 64) throw new Error("wallet signature too short");
  const w = enc.encode(wallet.toLowerCase());
  let ikm = walletSignature;
  if (passphrase) {
    const salt = sha256(concat(enc.encode("pqlaunch/salt/"), w));
    ikm = concat(walletSignature, scrypt(enc.encode(passphrase.normalize("NFKC")), salt, { N: 2 ** 15, r: 8, p: 1, dkLen: 32 }));
  }
  return {
    skSeed: hkdf(sha256, ikm, HKDF_SALT, concat(enc.encode("sk:"), w), 32),
    pubSeed: hkdf(sha256, ikm, HKDF_SALT, concat(enc.encode("pub:"), w), 32),
  };
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let s = "";
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = "1" + s;
  }
  return s;
}

/** Adresse lisible de l'identité : pq1 + base58(keccak256(pubSeed || racine)[0..20]). */
export function pqAddress(pubSeed: Uint8Array, root: Uint8Array): string {
  return "pq1" + base58(keccak_256(concat(pubSeed, root)).slice(0, 20));
}

export async function buildIdentity(seeds: Seeds, hardened: boolean, onProgress?: (leaves: number) => void): Promise<Identity> {
  const tree = await buildTree(seeds.skSeed, seeds.pubSeed, onProgress);
  return { ...seeds, tree, root: tree.root, address: pqAddress(seeds.pubSeed, tree.root), hardened };
}

// ------------------------------------------------------------------ clés dérivées (vault, pool)

/** Familles de clés à usage unique dérivées de l'identité. */
export const KeyDomain = { VaultMain: "vault/main", VaultRecovery: "vault/recovery", Pool: "pool" } as const;
export type KeyDomainId = (typeof KeyDomain)[keyof typeof KeyDomain];

function u32(x: number): Uint8Array {
  if (!Number.isSafeInteger(x) || x < 0 || x > 0xffffffff) throw new Error("invalid index");
  const a = new Uint8Array(4);
  new DataView(a.buffer).setUint32(0, x);
  return a;
}

/**
 * Clé WOTS+ autonome numéro `index` de la famille `domain`.
 * Vault : la clé principale d'indice n signe l'action de nonce n ; la clé de secours d'indice r
 * signe la r-ième récupération. Pool : la clé d'indice n signe le retrait de nonce n.
 */
export function subKey(id: Seeds, domain: KeyDomainId, index: number): Seeds {
  const salt = enc.encode(`pqlaunch/${domain}/v1`);
  return {
    skSeed: hkdf(sha256, id.skSeed, salt, concat(enc.encode("sk"), u32(index)), 32),
    pubSeed: hkdf(sha256, id.skSeed, salt, concat(enc.encode("pub"), u32(index)), 32),
  };
}

export function subKeyHash(id: Seeds, domain: KeyDomainId, index: number): Uint8Array {
  const k = subKey(id, domain, index);
  return pubKeyHash(k.skSeed, k.pubSeed);
}

export function subKeySign(id: Seeds, domain: KeyDomainId, index: number, messageHash: Uint8Array): Uint8Array {
  const k = subKey(id, domain, index);
  return wotsSign(k.skSeed, k.pubSeed, messageHash);
}
