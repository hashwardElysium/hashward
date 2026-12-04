// Builds the 256 one-time public keys off the main thread (~770,000 keccak256 calls).
// The seed never leaves this browser tab: it is passed from the page to this worker in memory.
import { pubKeyHash } from "@pq/wots";
import { LEAVES, leafSkSeed } from "@pq/xmss";

type Req = { skSeed: Uint8Array; pubSeed: Uint8Array };

self.onmessage = (e: MessageEvent<Req>) => {
  const { skSeed, pubSeed } = e.data;
  const out = new Uint8Array(32 * LEAVES);
  for (let i = 0; i < LEAVES; i++) {
    out.set(pubKeyHash(leafSkSeed(skSeed, i), pubSeed, i), 32 * i);
    if ((i & 3) === 3) (self as unknown as Worker).postMessage({ done: i + 1 });
  }
  (self as unknown as Worker).postMessage({ leaves: out }, [out.buffer]);
};
