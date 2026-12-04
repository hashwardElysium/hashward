// HYPE/USD from the Hyperliquid public API, cached 30 s. Returns null when unavailable:
// the site then shows values in HYPE only.
let cache: { at: number; value: number | null } = { at: 0, value: null };
let fresh = 0; // when the value was last actually read
let inflight: Promise<number | null> | null = null;

export async function nativeUsd(): Promise<number | null> {
  if ((process.env.NEXT_PUBLIC_NATIVE_SYMBOL || "HYPE") !== "HYPE") return null;
  if (Date.now() - cache.at < 30_000) return cache.value;
  if (!inflight) {
    inflight = (async () => {
      try {
        const r = await fetch("https://api.hyperliquid.xyz/info", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ type: "allMids" }),
          signal: AbortSignal.timeout(4000),
          cache: "no-store",
        });
        if (!r.ok) throw new Error(String(r.status));
        const j = (await r.json()) as Record<string, string>;
        const v = Number(j.HYPE);
        if (!(Number.isFinite(v) && v > 0)) throw new Error("no price");
        fresh = Date.now();
        cache = { at: fresh, value: v };
      } catch {
        // keep the last known value for 10 minutes rather than flapping, then show no USD at all
        cache = { at: Date.now(), value: Date.now() - fresh < 600_000 ? cache.value : null };
      }
      inflight = null;
      return cache.value;
    })();
  }
  return inflight;
}
