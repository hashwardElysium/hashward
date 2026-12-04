/**
 * Lancement scellé : les détails du token sont chiffrés (AES-256-GCM) dans le navigateur et seuls
 * le texte chiffré et un engagement sont publiés on-chain (PQLaunchpad.seal). Au lancement, la
 * clé part avec la transaction (`sealSalt`) : le contrat vérifie l'engagement, et n'importe qui
 * peut déchiffrer l'annonce et constater qu'elle décrivait bien ce token.
 *
 * AES-256 garde ~128 bits de sécurité face à Grover, la même marge que le hachage 256 bits.
 * Le scellé cache ce qui arrive, pas ce qui est en ligne : une fois lancé, le token est public.
 */
import { bytesToHex, hexToBytes, type Hex } from "viem";

export type SealedDetails = { token: string; name: string; symbol: string; uri: string; quote: string; flags: number; fee: number };

async function aesKey(key: Uint8Array, usage: KeyUsage) {
  return crypto.subtle.importKey("raw", key as BufferSource, "AES-GCM", false, [usage]);
}

/** Chiffre les détails. `key` (32 octets aléatoires) est le `sealSalt` révélé au lancement. */
export async function sealDetails(details: SealedDetails, key: Uint8Array = crypto.getRandomValues(new Uint8Array(32))) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(details));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(key, "encrypt"), plain));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv, 0);
  out.set(ct, 12);
  return { key: bytesToHex(key), ciphertext: bytesToHex(out) };
}

/** Déchiffre une annonce avec la clé révélée. Lève une erreur si la clé ne correspond pas. */
export async function openSeal(ciphertext: Hex, key: Hex): Promise<SealedDetails> {
  const raw = hexToBytes(ciphertext);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: raw.slice(0, 12) },
    await aesKey(hexToBytes(key), "decrypt"),
    raw.slice(12),
  );
  return JSON.parse(new TextDecoder().decode(plain)) as SealedDetails;
}
