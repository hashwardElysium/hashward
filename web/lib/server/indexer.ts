/**
 * In-process indexer: reads the protocol's logs in block chunks and keeps a compact state on disk.
 *
 *  - incremental from DEPLOY_BLOCK, at most one pass every few seconds, triggered by requests;
 *  - a failed chunk is never skipped: `last` only moves once a whole chunk has been applied;
 *  - the state file is anchored on a block hash, so a reorg below the cursor or a restarted local
 *    chain makes the indexer start again from DEPLOY_BLOCK instead of serving stale data.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createPublicClient, defineChain, decodeEventLog, erc20Abi, formatUnits, http, parseAbi, parseAbiItem, type Address, type Hex, type Log } from "viem";
import { launchpadAbi, poolAbi, registryAbi, revenueAbi, tokenAbi, vaultAbi, vaultFactoryAbi } from "@pq/abis";
import { cfg, C, live, ZERO } from "../config";
import type { DayPoint, FeeEventView, RevenueView, StateView, TokenDetail, TokenView, TradeView, WalletView } from "../types";
import { nativeUsd } from "./price";

const CHUNK = BigInt(process.env.INDEX_CHUNK || "100000");
const MIN_INTERVAL_MS = 3000;
const CURVE_WIDTH = 27727;
const SUPPLY = 1e9;
const FLAG_REWARDS = 2;
const Q96 = 2 ** 96;

export const dataDir = () => resolve(process.env.DATA_DIR || "./data");
export const uploadDir = () => join(dataDir(), "u");

const swapEvent = parseAbiItem(
  "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)",
);
const rewardsAddedEvent = parseAbiItem("event RewardsAdded(uint256 amount)");
const pmAbi = parseAbi(["function poolManager() view returns (address)"]);

type TokRaw = {
  address: string; creator: string; quote: string; name: string; symbol: string; uri: string; flags: number; fee?: number;
  root: string; leaf: number; poolId: string; block: number; ts: number; tx: string; gradTick: number; tokenIs0: boolean;
  image: string | null; description: string; website: string; x: string;
  /** current price, raw quote units per raw token unit */
  p: number;
  trades: number; vol: string; fees: string; toHolders: string; burned: string; rewardsAdded: string;
};
type TradeRaw = { ts: number; tx: string; trader: string; buy: boolean; q: string; a: string; p: number };
type QuoteRaw = { enabled: boolean; gradTick: number; symbol: string; decimals: number };
type DayRaw = { launches: number; fees: string; volume: string; trades: number };

type State = {
  v: 2;
  key: string;
  last: number;
  anchor: string | null;
  poolManager: string | null;
  tokens: Record<string, TokRaw>;
  order: string[];
  trades: Record<string, TradeRaw[]>;
  ids: Record<string, { root: string; pubSeed: string; ts: number }>;
  roots: Record<string, { account: string; pubSeed: string; ts: number }>;
  vaults: Record<string, string>;
  quotes: Record<string, QuoteRaw>;
  feeEvents: { token: string; fees: string; burned: string; toHolders: string; ts: number; tx: string }[];
  dist: { toBuyback: string; toPool: string; toTreasury: string; ts: number; tx: string }[];
  buybacks: { spent: string; burned: string; ts: number; tx: string }[];
  sealed: number;
  days: Record<string, DayRaw>;
};

const stateKey = () => `${cfg.chainId}:${C.launchpad}:${C.registry}:${cfg.deployBlock}`.toLowerCase();

function fresh(): State {
  return {
    v: 2, key: stateKey(), last: Number(cfg.deployBlock) - 1, anchor: null, poolManager: null,
    tokens: {}, order: [], trades: {}, ids: {}, roots: {}, vaults: {}, quotes: {},
    feeEvents: [], dist: [], buybacks: [], sealed: 0, days: {},
  };
}

type Ctx = {
  state: State;
  head: number;
  lastRun: number;
  running: Promise<void> | null;
  error: string | null;
  liveCache: { at: number; value: LiveReads | null };
};
type LiveReads = { revenue: RevenueView; identities: number; vaults: number };

const g = globalThis as unknown as { __pqIndexer?: Ctx };

// The public RPC rate-limits JSON-RPC batches: where Multicall3 exists, contract reads are grouped
// into one eth_call instead and the other requests go out one by one.
const serverChain = defineChain({
  id: cfg.chainId,
  name: cfg.chainName,
  nativeCurrency: { name: cfg.nativeSymbol, symbol: cfg.nativeSymbol, decimals: 18 },
  rpcUrls: { default: { http: [cfg.rpcUrl] } },
  ...(cfg.multicall3 ? { contracts: { multicall3: { address: cfg.multicall3 } } } : {}),
});
const client = createPublicClient({
  chain: serverChain,
  ...(cfg.multicall3 ? { batch: { multicall: true } } : {}),
  transport: http(cfg.rpcUrl, { batch: !cfg.multicall3, timeout: 20_000 }),
});

function stateFile() {
  return join(dataDir(), `index-${cfg.chainId}-${(cfg.launchpad || "none").toLowerCase()}.json`);
}

function load(): State {
  try {
    const s = JSON.parse(readFileSync(stateFile(), "utf8")) as State;
    if (s.v === 2 && s.key === stateKey()) return s;
  } catch {}
  return fresh();
}

function save(s: State) {
  mkdirSync(dataDir(), { recursive: true });
  const tmp = stateFile() + ".tmp";
  writeFileSync(tmp, JSON.stringify(s));
  renameSync(tmp, stateFile());
}

function ctx(): Ctx {
  if (!g.__pqIndexer) g.__pqIndexer = { state: load(), head: 0, lastRun: 0, running: null, error: null, liveCache: { at: 0, value: null } };
  return g.__pqIndexer;
}

const lc = (s: string) => s.toLowerCase();
const add = (a: string, b: bigint) => (BigInt(a) + b).toString();
const dayOf = (ts: number) => new Date(ts * 1000).toISOString().slice(0, 10);

/** Metadata is only ever read from our own upload folder, never fetched from the network. */
function localMetadata(uri: string): { image: string | null; description: string; website: string; x: string } {
  const none = { image: null, description: "", website: "", x: "" };
  const m = /\/u\/([0-9a-f]{64})\.json$/.exec(uri);
  if (!m) return none;
  if (cfg.siteUrl && !uri.startsWith(cfg.siteUrl + "/u/")) return none;
  try {
    const j = JSON.parse(readFileSync(join(uploadDir(), `${m[1]}.json`), "utf8")) as Record<string, unknown>;
    const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
    const img = /\/u\/([0-9a-f]{64}\.(png|jpg|webp|gif))$/.exec(str(j.image, 400));
    const url = (v: unknown) => {
      const s = str(v, 200);
      return /^https:\/\/[^\s<>"']+$/.test(s) ? s : "";
    };
    return {
      image: img && existsSync(join(uploadDir(), img[1])) ? `/u/${img[1]}` : null,
      description: str(j.description, 600),
      website: url(j.website),
      x: url(j.x),
    };
  } catch {
    return none;
  }
}

async function applyChunk(s: State, from: bigint, to: bigint) {
  if (!s.poolManager) {
    s.poolManager = (await client.readContract({ address: C.launchpad, abi: pmAbi, functionName: "poolManager" })) as string;
  }
  const mainLogs = await client.getLogs({ address: [C.launchpad, C.registry, C.vaultFactory, C.revenue], fromBlock: from, toBlock: to });
  // RewardsAdded is emitted by the tokens themselves: ask for the rewards tokens already known,
  // plus those created in this very chunk.
  const createdHere: Address[] = [];
  for (const l of mainLogs) {
    if (lc(l.address) !== lc(C.launchpad)) continue;
    try {
      const d = decodeEventLog({ abi: launchpadAbi, data: l.data, topics: l.topics });
      if (d.eventName === "TokenCreated" && d.args.flags & FLAG_REWARDS) createdHere.push(d.args.token);
    } catch {}
  }
  // Every swap of our pools, whoever routed it: most trades come from terminals and routers that
  // call the PoolManager directly, so the launchpad's own Trade events are only part of the market.
  const poolOf = new Map<string, string>(Object.values(s.tokens).map((t) => [lc(t.poolId), lc(t.address)]));
  for (const l of mainLogs) {
    if (lc(l.address) !== lc(C.launchpad)) continue;
    try {
      const d = decodeEventLog({ abi: launchpadAbi, data: l.data, topics: l.topics });
      if (d.eventName === "TokenCreated") poolOf.set(lc(d.args.poolId), lc(d.args.token));
    } catch {}
  }
  const poolIds = [...poolOf.keys()] as Hex[];
  const swapLogs = [];
  for (let i = 0; i < poolIds.length; i += 300) {
    swapLogs.push(...(await client.getLogs({ address: s.poolManager as Address, event: swapEvent, args: { id: poolIds.slice(i, i + 300) }, fromBlock: from, toBlock: to })));
  }
  const padSwaps = swapLogs.filter((x) => lc(x.args.sender!) === lc(C.launchpad));
  const extSwaps = swapLogs.filter((x) => lc(x.args.sender!) !== lc(C.launchpad));
  // who sent the transaction: the swap's `sender` is only the router
  const fromOf = new Map<string, string>();
  const extTxs = [...new Set(extSwaps.map((x) => x.transactionHash!))];
  for (let i = 0; i < extTxs.length; i += 25) {
    const got = await Promise.all(extTxs.slice(i, i + 25).map((hash) => client.getTransaction({ hash }).catch(() => null)));
    got.forEach((t, k) => t && fromOf.set(extTxs[i + k], t.from));
  }

  const rewardTokens = [...Object.values(s.tokens).filter((t) => t.flags & FLAG_REWARDS).map((t) => t.address as Address), ...createdHere];
  const rewardLogs: Log[] = [];
  for (let i = 0; i < rewardTokens.length; i += 400) {
    rewardLogs.push(...(await client.getLogs({ address: rewardTokens.slice(i, i + 400), event: rewardsAddedEvent, fromBlock: from, toBlock: to })));
  }

  const all = [...mainLogs, ...rewardLogs, ...extSwaps].sort((a, b) =>
    a.blockNumber === b.blockNumber ? Number(a.logIndex) - Number(b.logIndex) : Number(a.blockNumber! - b.blockNumber!),
  );
  const blocks = [...new Set(all.map((l) => l.blockNumber!))];
  const tsOf = new Map<bigint, number>();
  for (let i = 0; i < blocks.length; i += 50) {
    const got = await Promise.all(blocks.slice(i, i + 50).map((n) => client.getBlock({ blockNumber: n })));
    got.forEach((b) => tsOf.set(b.number, Number(b.timestamp)));
  }
  const swapsByTx = new Map<string, typeof padSwaps>();
  for (const sl of padSwaps) {
    const k = sl.transactionHash!;
    if (!swapsByTx.has(k)) swapsByTx.set(k, []);
    swapsByTx.get(k)!.push(sl);
  }
  const newQuotes: string[] = [];
  const day = (ts: number) => (s.days[dayOf(ts)] ??= { launches: 0, fees: "0", volume: "0", trades: 0 });

  for (const l of all) {
    const ts = tsOf.get(l.blockNumber!)!;
    const tx = l.transactionHash!;
    const a = lc(l.address);
    try {
      if (a === lc(s.poolManager)) {
        // a swap of one of our pools that did not go through the launchpad
        const d = decodeEventLog({ abi: [swapEvent], data: l.data, topics: l.topics });
        const t = poolOf.get(lc(d.args.id));
        const tok = t ? s.tokens[t] : undefined;
        if (!t || !tok) continue;
        const abs = (v: bigint) => (v < 0n ? -v : v);
        const tokenDelta = tok.tokenIs0 ? d.args.amount0 : d.args.amount1;
        const quoteAmount = abs(tok.tokenIs0 ? d.args.amount1 : d.args.amount0);
        const tokenAmount = abs(tokenDelta);
        if (tokenAmount === 0n) continue;
        const r = Number(d.args.sqrtPriceX96) / Q96;
        const p = tok.tokenIs0 ? r * r : 1 / (r * r);
        tok.p = p;
        tok.trades += 1;
        tok.vol = add(tok.vol, quoteAmount);
        // the swapper's delta: a positive token amount means tokens were received (a buy)
        s.trades[t].push({ ts, tx, trader: fromOf.get(tx) ?? d.args.sender, buy: tokenDelta > 0n, q: quoteAmount.toString(), a: tokenAmount.toString(), p });
        if (s.trades[t].length > 3000) s.trades[t].splice(0, s.trades[t].length - 3000);
        const dd = day(ts);
        dd.trades += 1;
        if (lc(tok.quote) === ZERO) dd.volume = add(dd.volume, quoteAmount);
      } else if (a === lc(C.launchpad)) {
        const d = decodeEventLog({ abi: launchpadAbi, data: l.data, topics: l.topics });
        if (d.eventName === "QuoteSet") {
          const q = lc(d.args.quote);
          const prev = s.quotes[q];
          s.quotes[q] = { enabled: d.args.enabled, gradTick: d.args.gradTick, symbol: prev?.symbol ?? (q === ZERO ? cfg.nativeSymbol : ""), decimals: prev?.decimals ?? 18 };
          if (q !== ZERO && !prev) newQuotes.push(q);
        } else if (d.eventName === "Sealed") {
          s.sealed += 1;
        } else if (d.eventName === "TokenCreated") {
          const t = lc(d.args.token);
          const quote = lc(d.args.quote);
          const gradTick = s.quotes[quote]?.gradTick ?? 0;
          const tokenIs0 = BigInt(t) < BigInt(quote);
          s.tokens[t] = {
            address: d.args.token, creator: d.args.creator, quote: d.args.quote, name: d.args.name, symbol: d.args.symbol, uri: d.args.uri,
            flags: d.args.flags, fee: Number(d.args.fee), root: d.args.root, leaf: Number(d.args.leaf), poolId: d.args.poolId, block: Number(l.blockNumber), ts, tx,
            gradTick, tokenIs0, ...localMetadata(d.args.uri),
            p: Math.pow(1.0001, gradTick - CURVE_WIDTH),
            trades: 0, vol: "0", fees: "0", toHolders: "0", burned: "0", rewardsAdded: "0",
          };
          s.order.push(t);
          s.trades[t] = [];
          day(ts).launches += 1;
        } else if (d.eventName === "Trade") {
          const t = lc(d.args.token);
          const tok = s.tokens[t];
          if (!tok) continue;
          // price after the trade: the PoolManager Swap of this pool emitted just before, in the same tx
          const sw = (swapsByTx.get(tx) ?? [])
            .filter((x) => lc(x.args.id!) === lc(tok.poolId) && Number(x.logIndex) < Number(l.logIndex))
            .pop();
          let p = Number(d.args.quoteAmount) / Number(d.args.tokenAmount);
          if (sw) {
            const r = Number(sw.args.sqrtPriceX96!) / Q96;
            p = tok.tokenIs0 ? r * r : 1 / (r * r);
          }
          tok.p = p;
          tok.trades += 1;
          tok.vol = add(tok.vol, d.args.quoteAmount);
          s.trades[t].push({ ts, tx, trader: d.args.trader, buy: d.args.isBuy, q: d.args.quoteAmount.toString(), a: d.args.tokenAmount.toString(), p });
          // the chart and the list only need the recent trades; totals are kept in tok.trades / tok.vol
          if (s.trades[t].length > 3000) s.trades[t].splice(0, s.trades[t].length - 3000);
          const dd = day(ts);
          dd.trades += 1;
          if (lc(tok.quote) === ZERO) dd.volume = add(dd.volume, d.args.quoteAmount);
        } else if (d.eventName === "FeesCollected") {
          const t = lc(d.args.token);
          const tok = s.tokens[t];
          if (!tok) continue;
          tok.fees = add(tok.fees, d.args.quoteFees);
          tok.toHolders = add(tok.toHolders, d.args.toHolders);
          tok.burned = add(tok.burned, d.args.tokensBurned);
          s.feeEvents.push({ token: t, fees: d.args.quoteFees.toString(), burned: d.args.tokensBurned.toString(), toHolders: d.args.toHolders.toString(), ts, tx });
          if (lc(tok.quote) === ZERO) day(ts).fees = add(day(ts).fees, d.args.quoteFees);
        }
      } else if (a === lc(C.registry)) {
        const d = decodeEventLog({ abi: registryAbi, data: l.data, topics: l.topics });
        if (d.eventName === "Registered") {
          s.ids[lc(d.args.account)] = { root: d.args.root, pubSeed: d.args.pubSeed, ts };
          s.roots[lc(d.args.root)] = { account: d.args.account, pubSeed: d.args.pubSeed, ts };
        } else if (d.eventName === "Rotated") {
          s.ids[lc(d.args.account)] = { root: d.args.newRoot, pubSeed: d.args.newPubSeed, ts };
          s.roots[lc(d.args.newRoot)] = { account: d.args.account, pubSeed: d.args.newPubSeed, ts };
        }
      } else if (a === lc(C.vaultFactory)) {
        const d = decodeEventLog({ abi: vaultFactoryAbi, data: l.data, topics: l.topics });
        if (d.eventName === "VaultCreated") s.vaults[lc(d.args.owner)] = d.args.vault;
      } else if (a === lc(C.revenue)) {
        const d = decodeEventLog({ abi: revenueAbi, data: l.data, topics: l.topics });
        if (d.eventName === "Distributed") {
          s.dist.push({ toBuyback: d.args.toBuyback.toString(), toPool: d.args.toPool.toString(), toTreasury: d.args.toTreasury.toString(), ts, tx });
        } else if (d.eventName === "Buyback") {
          s.buybacks.push({ spent: d.args.spent.toString(), burned: d.args.burned.toString(), ts, tx });
        }
      } else if (s.tokens[a]) {
        const d = decodeEventLog({ abi: [rewardsAddedEvent], data: l.data, topics: l.topics });
        s.tokens[a].rewardsAdded = add(s.tokens[a].rewardsAdded, d.args.amount);
      }
    } catch (e) {
      // an event of these contracts that we do not model (OwnershipTransferred, LeafConsumed…)
      if (!(e instanceof Error) || !/AbiEventSignatureNotFound|not found on ABI/i.test(e.name + e.message)) throw e;
    }
  }
  for (const q of newQuotes) {
    try {
      const [symbol, decimals] = await Promise.all([
        client.readContract({ address: q as Address, abi: erc20Abi, functionName: "symbol" }),
        client.readContract({ address: q as Address, abi: erc20Abi, functionName: "decimals" }),
      ]);
      s.quotes[q].symbol = String(symbol).slice(0, 16);
      s.quotes[q].decimals = Number(decimals);
    } catch {
      s.quotes[q].symbol = "TOKEN";
    }
  }
}

async function run(c: Ctx) {
  let s = c.state;
  const head = Number(await client.getBlockNumber());
  c.head = head;
  // anchor check: the block we stopped at must still be the same block
  if (s.last >= Number(cfg.deployBlock)) {
    // a lagging RPC backend can report a head behind ours for a moment: skip this run, keep the state
    if (head < s.last) return;
    let ok = true;
    if (s.anchor) {
      const b = await client.getBlock({ blockNumber: BigInt(s.last) });
      ok = b.hash === s.anchor;
    }
    if (!ok) {
      s = c.state = fresh();
    }
  }
  let chunks = 0;
  while (s.last < head && chunks < 40) {
    const from = BigInt(s.last + 1);
    const to = from + CHUNK - 1n > BigInt(head) ? BigInt(head) : from + CHUNK - 1n;
    // work on a copy: a chunk is applied entirely or not at all
    const next = structuredClone(s);
    await applyChunk(next, from, to);
    next.last = Number(to);
    next.anchor = (await client.getBlock({ blockNumber: to })).hash;
    s = c.state = next;
    chunks++;
  }
  if (chunks) save(s);
}

/** Advance at most every few seconds. Waits briefly so a first request gets data, never for long. */
export async function advance(waitMs = 2500) {
  if (!live) return;
  const c = ctx();
  if (!c.running && Date.now() - c.lastRun >= MIN_INTERVAL_MS) {
    c.lastRun = Date.now();
    c.running = run(c)
      .then(() => {
        c.error = null;
      })
      .catch((e: unknown) => {
        c.error = e instanceof Error ? e.message.split("\n")[0].slice(0, 200) : "indexer error";
      })
      .finally(() => {
        c.running = null;
      });
  }
  if (c.running) await Promise.race([c.running, new Promise((r) => setTimeout(r, waitMs))]);
}

// ---------------------------------------------------------------------------------- views

const num = (v: string | bigint, decimals = 18) => Number(formatUnits(BigInt(v), decimals));

function tokenView(s: State, t: TokRaw, usd: number | null, now: number): TokenView {
  const q = s.quotes[lc(t.quote)] ?? { symbol: "", decimals: 18, enabled: false, gradTick: t.gradTick };
  const native = lc(t.quote) === ZERO;
  const scale = Math.pow(10, 18 - q.decimals);
  const startRaw = Math.pow(1.0001, t.gradTick - CURVE_WIDTH);
  const gradRaw = Math.pow(1.0001, t.gradTick);
  const price = t.p * scale;
  const trades = s.trades[lc(t.address)] ?? [];
  const sa = Math.sqrt(startRaw);
  const progress = Math.max(0, Math.min(1, (Math.sqrt(t.p) - sa) / (Math.sqrt(gradRaw) - sa)));
  // 24 h change: against the last price known 24 h ago (the launch price for a younger token)
  let ref = startRaw;
  for (let i = trades.length - 1; i >= 0; i--) {
    if (trades[i].ts <= now - 86400) {
      ref = trades[i].p;
      break;
    }
  }
  const step = Math.max(1, Math.ceil(trades.length / 30));
  const spark = [startRaw, ...trades.filter((_, i) => i % step === step - 1 || i === trades.length - 1).map((x) => x.p)].map((p) => p * scale * SUPPLY);
  const volume = num(t.vol, q.decimals);
  const fees = num(t.fees, q.decimals);
  return {
    address: t.address, creator: t.creator, quote: t.quote, quoteSymbol: q.symbol || "?", quoteDecimals: q.decimals, name: t.name, symbol: t.symbol, uri: t.uri,
    flags: t.flags, fee: t.fee ?? 10000, root: t.root, leaf: t.leaf, ts: t.ts, block: t.block, tx: t.tx,
    image: t.image, description: t.description, website: t.website, x: t.x,
    price, startPrice: startRaw * scale, mcap: price * SUPPLY, mcapUsd: native && usd ? price * SUPPLY * usd : null,
    graduated: t.p >= gradRaw, progress,
    trades: t.trades, volume, volumeUsd: native && usd ? volume * usd : null,
    fees, feesUsd: native && usd ? fees * usd : null,
    toHolders: num(t.rewardsAdded !== "0" ? t.rewardsAdded : t.toHolders, q.decimals), burned: num(t.burned),
    change24h: trades.length ? t.p / ref - 1 : null,
    spark,
  };
}

async function liveReads(c: Ctx): Promise<LiveReads | null> {
  if (Date.now() - c.liveCache.at < 5000) return c.liveCache.value;
  try {
    const r = (fn: string) => client.readContract({ address: C.revenue, abi: revenueAbi, functionName: fn as "buybackBps" });
    const p = (fn: string) => client.readContract({ address: C.pool, abi: poolAbi, functionName: fn as "totalDeposits" });
    const [buybackBps, poolBps, platformToken, totalDistributed, totalBuybackSpent, totalBurned, totalToPool, totalToTreasury, buybackReserve, bal, poolDeposits, poolDepositors, poolRewards, identities, vaults] =
      await Promise.all([
        r("buybackBps"), r("poolBps"), r("platformToken"), r("totalDistributed"), r("totalBuybackSpent"), r("totalBurned"), r("totalToPool"), r("totalToTreasury"), r("buybackReserve"),
        client.getBalance({ address: C.revenue }),
        p("totalDeposits"), p("depositors"), p("totalRewards"),
        client.readContract({ address: C.registry, abi: registryAbi, functionName: "identityCount" }),
        client.readContract({ address: C.vaultFactory, abi: vaultFactoryAbi, functionName: "vaultCount" }),
      ]);
    const pt = String(platformToken);
    const n = (v: unknown) => num(v as bigint);
    const value: LiveReads = {
      revenue: {
        buybackBps: Number(buybackBps), poolBps: Number(poolBps),
        platformToken: lc(pt) === ZERO ? null : pt,
        platformSymbol: c.state.tokens[lc(pt)]?.symbol ?? null,
        totalDistributed: n(totalDistributed), totalBuybackSpent: n(totalBuybackSpent), totalBurned: n(totalBurned),
        totalToPool: n(totalToPool), totalToTreasury: n(totalToTreasury), buybackReserve: n(buybackReserve),
        pending: Math.max(0, n(bal) - n(buybackReserve)),
        poolDeposits: n(poolDeposits), poolDepositors: Number(poolDepositors), poolRewards: n(poolRewards),
      },
      identities: Number(identities), vaults: Number(vaults),
    };
    c.liveCache = { at: Date.now(), value };
  } catch {
    c.liveCache = { at: Date.now(), value: c.liveCache.value };
  }
  return c.liveCache.value;
}

const emptyStats = { tokens: 0, graduated: 0, identities: 0, vaults: 0, trades: 0, volume: 0, fees: 0, toHolders: 0, burnedTokens: 0, sealed: 0 };

export async function getState(): Promise<StateView> {
  if (!live) {
    return { live: false, syncing: false, error: null, indexedBlock: 0, headBlock: 0, nativeUsd: null, stats: emptyStats, revenue: null, quotes: [], tokens: [], days: [], feeEvents: [], distributions: [], buybacks: [] };
  }
  await advance();
  const c = ctx();
  const s = c.state;
  const [usd, lr] = await Promise.all([nativeUsd(), liveReads(c)]);
  const now = Math.floor(Date.now() / 1000);
  const tokens = s.order.map((a) => tokenView(s, s.tokens[a], usd, now)).reverse();
  const nat = tokens.filter((t) => lc(t.quote) === ZERO);
  const days: DayPoint[] = Object.entries(s.days)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .slice(-30)
    .map(([day, d]) => ({ day, launches: d.launches, fees: num(d.fees), volume: num(d.volume), trades: d.trades }));
  const feeEvents: FeeEventView[] = s.feeEvents.slice(-12).reverse().map((f) => {
    const t = s.tokens[f.token];
    const dec = s.quotes[lc(t.quote)]?.decimals ?? 18;
    return { token: t.address, symbol: t.symbol, image: t.image, fees: num(f.fees, dec), toHolders: num(f.toHolders, dec), burned: num(f.burned), ts: f.ts, tx: f.tx, native: lc(t.quote) === ZERO };
  });
  return {
    live: true,
    syncing: s.last < c.head,
    error: c.error,
    indexedBlock: s.last,
    headBlock: c.head,
    nativeUsd: usd,
    stats: {
      tokens: tokens.length,
      graduated: tokens.filter((t) => t.graduated).length,
      identities: lr?.identities ?? Object.keys(s.ids).length,
      vaults: lr?.vaults ?? Object.keys(s.vaults).length,
      trades: tokens.reduce((n, t) => n + t.trades, 0),
      volume: nat.reduce((n, t) => n + t.volume, 0),
      fees: nat.reduce((n, t) => n + t.fees, 0),
      toHolders: nat.reduce((n, t) => n + t.toHolders, 0),
      burnedTokens: tokens.reduce((n, t) => n + t.burned, 0),
      sealed: s.sealed,
    },
    revenue: lr?.revenue ?? null,
    quotes: Object.entries(s.quotes).map(([address, q]) => ({ address, symbol: q.symbol, enabled: q.enabled, decimals: q.decimals })),
    tokens,
    days,
    feeEvents,
    distributions: s.dist.slice(-10).reverse().map((d) => ({ toBuyback: num(d.toBuyback), toPool: num(d.toPool), toTreasury: num(d.toTreasury), ts: d.ts, tx: d.tx })),
    buybacks: s.buybacks.slice(-10).reverse().map((d) => ({ spent: num(d.spent), burned: num(d.burned), ts: d.ts, tx: d.tx })),
  };
}

export async function getToken(address: string): Promise<TokenDetail | null> {
  if (!live) return null;
  await advance();
  const s = ctx().state;
  const t = s.tokens[lc(address)];
  if (!t) return null;
  const usd = await nativeUsd();
  const q = s.quotes[lc(t.quote)] ?? { decimals: 18 };
  const scale = Math.pow(10, 18 - q.decimals);
  const raw = s.trades[lc(address)] ?? [];
  const view = (x: TradeRaw): TradeView => ({ ts: x.ts, tx: x.tx, trader: x.trader, buy: x.buy, quote: num(x.q, q.decimals), amount: num(x.a), price: x.p * scale, mcap: x.p * scale * SUPPLY });
  const step = Math.max(1, Math.ceil(raw.length / 600));
  const chart = [
    { ts: t.ts, mcap: Math.pow(1.0001, t.gradTick - CURVE_WIDTH) * scale * SUPPLY },
    ...raw.filter((_, i) => i % step === step - 1 || i === raw.length - 1).map((x) => ({ ts: x.ts, mcap: x.p * scale * SUPPLY })),
  ];
  return {
    token: tokenView(s, t, usd, Math.floor(Date.now() / 1000)),
    pubSeed: s.roots[lc(t.root)]?.pubSeed ?? null,
    trades: raw.slice(-300).reverse().map(view),
    chart,
    nativeUsd: usd,
  };
}

export async function getWallet(address: string): Promise<WalletView | null> {
  if (!live) return null;
  await advance();
  const s = ctx().state;
  const account = address as Address;
  const usd = await nativeUsd();
  const now = Math.floor(Date.now() / 1000);
  const [idRaw, vaultAddr] = await Promise.all([
    client.readContract({ address: C.registry, abi: registryAbi, functionName: "identityOf", args: [account] }),
    client.readContract({ address: C.vaultFactory, abi: vaultFactoryAbi, functionName: "vaultOf", args: [account] }),
  ]);
  let identity: WalletView["identity"] = null;
  const root = idRaw[1] as Hex;
  if (BigInt(root) !== 0n) {
    const used = (await client.readContract({ address: C.registry, abi: registryAbi, functionName: "usedLeaves", args: [root] })) as bigint;
    let count = 0;
    let next = 256;
    for (let i = 0; i < 256; i++) {
      if ((used >> BigInt(i)) & 1n) count++;
      else if (next === 256) next = i;
    }
    identity = { root, pubSeed: idRaw[0] as string, registeredAt: Number(idRaw[2]), generation: Number(idRaw[3]), used: count, nextLeaf: next, usedBitmap: used.toString() };
  }
  let vault: WalletView["vault"] = null;
  if (lc(vaultAddr as string) !== ZERO) {
    const va = vaultAddr as Address;
    const toks = s.order.slice(-150).map((a) => s.tokens[a]);
    const [native, nonce, recoveries, bals, claims] = await Promise.all([
      client.getBalance({ address: va }),
      client.readContract({ address: va, abi: vaultAbi, functionName: "nonce" }),
      client.readContract({ address: va, abi: vaultAbi, functionName: "recoveries" }),
      Promise.all(toks.map((t) => client.readContract({ address: t.address as Address, abi: tokenAbi, functionName: "balanceOf", args: [va] }))),
      Promise.all(toks.map((t) => (t.flags & FLAG_REWARDS ? client.readContract({ address: t.address as Address, abi: tokenAbi, functionName: "claimable", args: [va] }) : Promise.resolve(0n)))),
    ]);
    vault = {
      address: va, native: num(native), nonce: Number(nonce), recoveries: Number(recoveries),
      tokens: toks
        .map((t, i) => ({ address: t.address, symbol: t.symbol, image: t.image, balance: num(bals[i] as bigint), claimable: num(claims[i] as bigint, s.quotes[lc(t.quote)]?.decimals ?? 18), rewards: Boolean(t.flags & FLAG_REWARDS) }))
        .filter((t) => t.balance > 0 || t.claimable > 0)
        .reverse(),
    };
  }
  const launched = s.order.map((a) => s.tokens[a]).filter((t) => lc(t.creator) === lc(address)).map((t) => tokenView(s, t, usd, now)).reverse();
  return { address: account, identity, vault, launched };
}
