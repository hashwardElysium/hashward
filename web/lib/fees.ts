import type { RevenueView } from "./types";

/** Where the pool fee of a buy goes, in % of the trade (`feePct` = the token's pool fee), from the on-chain configuration. */
export function feeParts(rev: RevenueView | null | undefined, rewards: boolean, feePct = 1) {
  const holders = rewards ? feePct / 2 : 0;
  const rest = feePct - holders;
  const buyback = rev && rev.platformToken ? (rest * rev.buybackBps) / 10000 : 0;
  const pool = rev && rev.poolDeposits > 0 ? (rest * rev.poolBps) / 10000 : 0;
  return [
    { k: "Quantum vaults holding the token", short: "Vault holders", v: holders, c: "var(--mint)" },
    { k: "Buyback and burn of the platform token", short: "Buyback and burn", v: buyback, c: "var(--mint2)" },
    { k: "Quantum pool depositors", short: "Pool depositors", v: pool, c: "#d9b36c" },
    { k: "Treasury", short: "Treasury", v: rest - buyback - pool, c: "#6e8882" },
  ];
}
/** Pool fee bounds of the launchpad contract (MIN_FEE / MAX_FEE), in %. */
export const MIN_FEE_PCT = 0.1;
export const MAX_FEE_PCT = 10;
/** Pool fee unit of the contract: hundredths of a bip (10000 = 1%). */
export const feeToPct = (fee: number) => fee / 10000;
export const pct = (v: number) => `${parseFloat(v.toFixed(3))}%`;
