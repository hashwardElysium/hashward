// Shapes returned by the API routes (server indexer -> client).

export type TokenView = {
  address: string;
  creator: string;
  quote: string;
  quoteSymbol: string;
  quoteDecimals: number;
  name: string;
  symbol: string;
  uri: string;
  flags: number;
  /** pool fee, hundredths of a bip (10000 = 1%) */
  fee: number;
  root: string;
  leaf: number;
  ts: number;
  block: number;
  tx: string;
  image: string | null;
  description: string;
  website: string;
  x: string;
  /** price in quote per token */
  price: number;
  startPrice: number;
  mcap: number;
  mcapUsd: number | null;
  graduated: boolean;
  /** share of the curve already sold, 0..1 (by quote raised) */
  progress: number;
  trades: number;
  volume: number;
  volumeUsd: number | null;
  fees: number;
  feesUsd: number | null;
  toHolders: number;
  burned: number;
  change24h: number | null;
  spark: number[];
};

export type TradeView = {
  ts: number;
  tx: string;
  trader: string;
  buy: boolean;
  quote: number;
  amount: number;
  price: number;
  mcap: number;
};

export type DayPoint = { day: string; launches: number; fees: number; volume: number; trades: number };

export type FeeEventView = { token: string; symbol: string; image: string | null; fees: number; toHolders: number; burned: number; ts: number; tx: string; native: boolean };

export type RevenueView = {
  buybackBps: number;
  poolBps: number;
  platformToken: string | null;
  platformSymbol: string | null;
  totalDistributed: number;
  totalBuybackSpent: number;
  totalBurned: number;
  totalToPool: number;
  totalToTreasury: number;
  buybackReserve: number;
  pending: number;
  poolDeposits: number;
  poolDepositors: number;
  poolRewards: number;
};

export type StateView = {
  live: boolean;
  syncing: boolean;
  error: string | null;
  indexedBlock: number;
  headBlock: number;
  nativeUsd: number | null;
  stats: {
    tokens: number;
    graduated: number;
    identities: number;
    vaults: number;
    trades: number;
    volume: number;
    fees: number;
    toHolders: number;
    burnedTokens: number;
    sealed: number;
  };
  revenue: RevenueView | null;
  quotes: { address: string; symbol: string; enabled: boolean; decimals: number }[];
  tokens: TokenView[];
  days: DayPoint[];
  feeEvents: FeeEventView[];
  distributions: { toBuyback: number; toPool: number; toTreasury: number; ts: number; tx: string }[];
  buybacks: { spent: number; burned: number; ts: number; tx: string }[];
};

export type TokenDetail = {
  token: TokenView;
  pubSeed: string | null;
  trades: TradeView[];
  chart: { ts: number; mcap: number }[];
  nativeUsd: number | null;
};

export type WalletView = {
  address: string;
  identity: { root: string; pubSeed: string; registeredAt: number; generation: number; used: number; nextLeaf: number; usedBitmap: string } | null;
  vault: { address: string; native: number; nonce: number; recoveries: number; tokens: { address: string; symbol: string; image: string | null; balance: number; claimable: number; rewards: boolean }[] } | null;
  launched: TokenView[];
};
