/**
 * Génère test/vectors/xmss.json : identités de test partagées entre l'implémentation TypeScript
 * (vitest) et les contrats (forge test). Déterministe.
 *
 * Chaque identité donne ses graines, ses 256 feuilles (pour que le signataire Solidity de test
 * puisse recalculer un chemin d'authentification sans régénérer l'arbre) et sa racine, plus
 * quelques signatures de référence.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { keccak_256 } from "@noble/hashes/sha3";
import { bytesToHex } from "viem";
import { buildTreeSync, sign } from "../src/xmss";

const k = (s: string) => keccak_256(new TextEncoder().encode(s));

const identities = [0, 1, 2].map((n) => {
  const skSeed = k(`pqlaunch-vector-sk-${n}`);
  const pubSeed = k(`pqlaunch-vector-pub-${n}`);
  const tree = buildTreeSync(skSeed, pubSeed);
  const sigLeaves = [0, 1, 77, 254, 255];
  const messages = sigLeaves.map((l) => k(`pqlaunch-vector-msg-${n}-${l}`));
  return {
    skSeed: bytesToHex(skSeed),
    pubSeed: bytesToHex(pubSeed),
    root: bytesToHex(tree.root),
    leaves: tree.levels[0].map((x) => bytesToHex(x)),
    sigLeaves,
    messages: messages.map((m) => bytesToHex(m)),
    signatures: sigLeaves.map((l, i) => bytesToHex(sign(skSeed, tree, l, messages[i]))),
  };
});

const path = resolve(process.cwd(), "../test/vectors/xmss.json");
mkdirSync(dirname(path), { recursive: true });
writeFileSync(path, JSON.stringify({ identities }, null, 1) + "\n");
console.log(`wrote ${identities.length} identities to ${path}`);
