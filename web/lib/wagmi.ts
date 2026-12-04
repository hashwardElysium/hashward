import { createPublicClient, createWalletClient, defineChain, http, type Address, type EIP1193RequestFn } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createConfig, createConnector, injected } from "wagmi";
import { cfg, devWalletKey } from "./config";

export const chain = defineChain({
  id: cfg.chainId,
  name: cfg.chainName,
  nativeCurrency: { name: cfg.nativeSymbol, symbol: cfg.nativeSymbol, decimals: 18 },
  rpcUrls: { default: { http: [cfg.rpcUrl] } },
  ...(cfg.explorerUrl ? { blockExplorers: { default: { name: "Explorer", url: cfg.explorerUrl } } } : {}),
  ...(cfg.multicall3 ? { contracts: { multicall3: { address: cfg.multicall3 } } } : {}),
});

/** Read-only client (public pages, no wallet). */
// With Multicall3, reads are grouped into one eth_call; JSON-RPC batches are rate-limited by the public RPC.
export const publicClient = createPublicClient({
  chain,
  ...(cfg.multicall3 ? { batch: { multicall: true } } : {}),
  transport: http(cfg.rpcUrl, { batch: !cfg.multicall3 }),
});

/**
 * Dev-only connector backed by a local private key. `devWalletKey` is undefined unless the
 * configured chain id is 31337 (see lib/config.ts), and the factory refuses any other chain.
 */
function devWallet(key: `0x${string}`) {
  if (chain.id !== 31337) throw new Error("dev wallet is only available on the local chain");
  const account = privateKeyToAccount(key);
  const wallet = createWalletClient({ account, chain, transport: http(cfg.rpcUrl) });
  let connected = false;
  const request = (async ({ method, params }: { method: string; params?: unknown[] }) => {
    const p = (params ?? []) as never[];
    switch (method) {
      case "eth_accounts":
        return connected ? [account.address] : [];
      case "eth_requestAccounts":
        return [account.address];
      case "eth_chainId":
        return `0x${chain.id.toString(16)}`;
      case "wallet_switchEthereumChain":
        return null;
      case "personal_sign":
        return account.signMessage({ message: { raw: p[0] as `0x${string}` } });
      case "eth_sendTransaction": {
        const tx = p[0] as { to?: Address; data?: `0x${string}`; value?: string; gas?: string };
        return wallet.sendTransaction({
          to: tx.to,
          data: tx.data,
          value: tx.value ? BigInt(tx.value) : undefined,
          gas: tx.gas ? BigInt(tx.gas) : undefined,
        });
      }
      default:
        return publicClient.request({ method, params } as never);
    }
  }) as EIP1193RequestFn;
  const provider = { request };

  return createConnector<typeof provider>((config) => ({
    id: "devWallet",
    name: "Dev wallet",
    type: "dev",
    async connect() {
      connected = true;
      return { accounts: [account.address], chainId: chain.id } as never;
    },
    async disconnect() {
      connected = false;
    },
    async getAccounts() {
      return [account.address];
    },
    async getChainId() {
      return chain.id;
    },
    async getProvider() {
      return provider;
    },
    async isAuthorized() {
      return connected;
    },
    onAccountsChanged() {},
    onChainChanged() {},
    onDisconnect() {
      config.emitter.emit("disconnect");
    },
  }));
}

export const wagmiConfig = createConfig({
  chains: [chain],
  connectors: [injected(), ...(devWalletKey ? [devWallet(devWalletKey)] : [])],
  transports: { [chain.id]: http(cfg.rpcUrl) },
  ssr: true,
});
