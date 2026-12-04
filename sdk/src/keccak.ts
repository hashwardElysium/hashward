/**
 * keccak256 pour les messages courts (un seul bloc, <= 135 octets), sans allocation par appel.
 * La génération d'une identité demande ~770 000 hachages de 96 octets : cette version est
 * plusieurs fois plus rapide qu'une implémentation générique. Les messages plus longs passent
 * par @noble/hashes. Les tests comparent les deux sur des entrées aléatoires.
 */
import { keccak_256 } from "@noble/hashes/sha3";

const ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];
// destination de la voie i après π : (x, y) -> (y, 2x + 3y)
const PI = new Uint8Array(25);
for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) PI[x + 5 * y] = y + 5 * ((2 * x + 3 * y) % 5);

const RC_HI = new Uint32Array([
  0x00000000, 0x00000000, 0x80000000, 0x80000000, 0x00000000, 0x00000000, 0x80000000, 0x80000000, 0x00000000, 0x00000000,
  0x00000000, 0x00000000, 0x00000000, 0x80000000, 0x80000000, 0x80000000, 0x80000000, 0x80000000, 0x00000000, 0x80000000,
  0x80000000, 0x80000000, 0x00000000, 0x80000000,
]);
const RC_LO = new Uint32Array([
  0x00000001, 0x00008082, 0x0000808a, 0x80008000, 0x0000808b, 0x80000001, 0x80008081, 0x00008009, 0x0000008a, 0x00000088,
  0x80008009, 0x8000000a, 0x8000808b, 0x0000008b, 0x00008089, 0x00008003, 0x00008002, 0x00000080, 0x0000800a, 0x8000000a,
  0x80008081, 0x00008080, 0x80000001, 0x80008008,
]);

const S = new Uint32Array(50); // voie i : poids faible en 2i, poids fort en 2i + 1
const S8 = new Uint8Array(S.buffer);
const B = new Uint32Array(50);
const C = new Uint32Array(10);
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

function permute() {
  for (let round = 0; round < 24; round++) {
    // θ
    for (let x = 0; x < 5; x++) {
      const i = 2 * x;
      C[i] = S[i] ^ S[i + 10] ^ S[i + 20] ^ S[i + 30] ^ S[i + 40];
      C[i + 1] = S[i + 1] ^ S[i + 11] ^ S[i + 21] ^ S[i + 31] ^ S[i + 41];
    }
    for (let x = 0; x < 5; x++) {
      const p = 2 * ((x + 4) % 5);
      const n = 2 * ((x + 1) % 5);
      const dLo = C[p] ^ ((C[n] << 1) | (C[n + 1] >>> 31));
      const dHi = C[p + 1] ^ ((C[n + 1] << 1) | (C[n] >>> 31));
      for (let y = 0; y < 50; y += 10) {
        S[2 * x + y] ^= dLo;
        S[2 * x + y + 1] ^= dHi;
      }
    }
    // ρ et π
    for (let i = 0; i < 25; i++) {
      const lo = S[2 * i];
      const hi = S[2 * i + 1];
      const r = ROT[i];
      const j = 2 * PI[i];
      if (r === 0) {
        B[j] = lo;
        B[j + 1] = hi;
      } else if (r < 32) {
        B[j] = (lo << r) | (hi >>> (32 - r));
        B[j + 1] = (hi << r) | (lo >>> (32 - r));
      } else if (r === 32) {
        B[j] = hi;
        B[j + 1] = lo;
      } else {
        const m = r - 32;
        B[j] = (hi << m) | (lo >>> (32 - m));
        B[j + 1] = (lo << m) | (hi >>> (32 - m));
      }
    }
    // χ
    for (let y = 0; y < 50; y += 10) {
      for (let x = 0; x < 5; x++) {
        const a = y + 2 * x;
        const b = y + 2 * ((x + 1) % 5);
        const c = y + 2 * ((x + 2) % 5);
        S[a] = B[a] ^ (~B[b] & B[c]);
        S[a + 1] = B[a + 1] ^ (~B[b + 1] & B[c + 1]);
      }
    }
    // ι
    S[0] ^= RC_LO[round];
    S[1] ^= RC_HI[round];
  }
}

export function keccak256(input: Uint8Array): Uint8Array {
  if (input.length > 135 || !LITTLE_ENDIAN) return keccak_256(input);
  S.fill(0);
  S8.set(input, 0);
  S8[input.length] ^= 0x01;
  S8[135] ^= 0x80;
  permute();
  return S8.slice(0, 32);
}
