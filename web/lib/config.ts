// Network, addresses and brand: everything comes from NEXT_PUBLIC_* (Elysium mainnet by default).
import type { Address } from "viem";

const env = (v: string | undefined, d = "") => (v && v.trim() ? v.trim() : d);
const addr = (v: string | undefined) => (/^0x[0-9a-fA-F]{40}$/.test(env(v)) ? (env(v) as Address) : undefined);

const chainId = Number(env(process.env.NEXT_PUBLIC_CHAIN_ID, "99901"));
const siteUrl = env(process.env.NEXT_PUBLIC_SITE_URL).replace(/\/$/, "");

export const cfg = {
  brand: env(process.env.NEXT_PUBLIC_BRAND, "Hashward"),
  chainId,
  chainName: env(process.env.NEXT_PUBLIC_CHAIN_NAME, "Elysium"),
  rpcUrl: env(process.env.NEXT_PUBLIC_RPC_URL, "https://rpc.elysium.kinetiq.xyz"),
  explorerUrl: env(process.env.NEXT_PUBLIC_EXPLORER_URL, chainId === 99901 ? "https://elysium.kinetiq.xyz/explorer" : "").replace(/\/$/, ""),
  nativeSymbol: env(process.env.NEXT_PUBLIC_NATIVE_SYMBOL, "HYPE"),
  launchpad: addr(process.env.NEXT_PUBLIC_LAUNCHPAD_ADDRESS),
  registry: addr(process.env.NEXT_PUBLIC_REGISTRY_ADDRESS),
  vaultFactory: addr(process.env.NEXT_PUBLIC_VAULT_FACTORY_ADDRESS),
  pool: addr(process.env.NEXT_PUBLIC_POOL_ADDRESS),
  revenue: addr(process.env.NEXT_PUBLIC_REVENUE_ADDRESS),
  /** The platform's own token, once launched (shown as the CA on the home page). */
  token: addr(process.env.NEXT_PUBLIC_TOKEN_ADDRESS),
  /** Multicall3: reads are grouped into one eth_call (the public RPC rate-limits JSON-RPC batches). */
  multicall3: addr(process.env.NEXT_PUBLIC_MULTICALL3) ?? (chainId === 99901 ? ("0xcA11bde05977b3631167028862bE2a173976CA11" as Address) : undefined),
  deployBlock: BigInt(env(process.env.NEXT_PUBLIC_DEPLOY_BLOCK, "0") || "0"),
  xUrl: env(process.env.NEXT_PUBLIC_X_URL),
  githubUrl: env(process.env.NEXT_PUBLIC_GITHUB_URL),
  docsUrl: env(process.env.NEXT_PUBLIC_DOCS_URL),
  siteUrl,
};

/** All five contracts are configured. */
export const live = Boolean(cfg.launchpad && cfg.registry && cfg.vaultFactory && cfg.pool && cfg.revenue);

/** Deployed addresses, for code paths that only run when `live` is true. */
export const C = {
  launchpad: cfg.launchpad as Address,
  registry: cfg.registry as Address,
  vaultFactory: cfg.vaultFactory as Address,
  pool: cfg.pool as Address,
  revenue: cfg.revenue as Address,
};

/**
 * Dev wallet: a connector backed by a local private key, to exercise the flows without a browser
 * wallet. Only ever enabled on the local anvil chain id; on any other chain the key is ignored.
 */
export const devWalletKey: `0x${string}` | undefined =
  chainId === 31337 && /^0x[0-9a-fA-F]{64}$/.test(env(process.env.NEXT_PUBLIC_DEV_WALLET_KEY))
    ? (env(process.env.NEXT_PUBLIC_DEV_WALLET_KEY) as `0x${string}`)
    : undefined;

/** Domain used in the identity derivation message: the hostname of the configured site URL. */
export function derivationDomain(): string {
  try {
    if (cfg.siteUrl) return new URL(cfg.siteUrl).hostname;
  } catch {}
  return typeof window !== "undefined" ? window.location.hostname : "localhost";
}

export const explorerAddress = (a: string) => (cfg.explorerUrl ? `${cfg.explorerUrl}/address/${a}` : "");
export const explorerTx = (h: string) => (cfg.explorerUrl ? `${cfg.explorerUrl}/tx/${h}` : "");

export const ZERO = "0x0000000000000000000000000000000000000000" as Address;
export const ZERO32 = `0x${"00".repeat(32)}` as `0x${string}`;
