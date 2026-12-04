/** Écrit sdk/src/abis.ts à partir des artefacts Foundry (lancer `forge build` avant). */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const contracts = {
  registryAbi: "PQIdentityRegistry",
  launchpadAbi: "PQLaunchpad",
  tokenAbi: "LaunchToken",
  vaultAbi: "QuantumVault",
  vaultFactoryAbi: "QuantumVaultFactory",
  poolAbi: "QuantumPool",
  revenueAbi: "RevenueRouter",
} as const;

let out = "/** Généré par scripts/gen-abis.ts — ne pas modifier à la main. */\n";
for (const [name, c] of Object.entries(contracts)) {
  const art = JSON.parse(readFileSync(resolve(process.cwd(), `../out/${c}.sol/${c}.json`), "utf8"));
  out += `\nexport const ${name} = ${JSON.stringify(art.abi)} as const;\n`;
}
writeFileSync(resolve(process.cwd(), "src/abis.ts"), out);
console.log("wrote src/abis.ts");
