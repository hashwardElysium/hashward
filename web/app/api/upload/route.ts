// Token metadata upload: one image (validated by its magic bytes) + a small JSON document.
// Files are content-addressed (sha256) and immutable.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NextResponse } from "next/server";
import { cfg } from "@/lib/config";
import { uploadDir } from "@/lib/server/indexer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_IMAGE = 4 * 1024 * 1024;
const WINDOW_MS = 10 * 60 * 1000;
const MAX_PER_WINDOW = 12;
const hits = new Map<string, number[]>();

function limited(ip: string) {
  const now = Date.now();
  const list = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  if (list.length >= MAX_PER_WINDOW) {
    hits.set(ip, list);
    return true;
  }
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < WINDOW_MS)) hits.delete(k);
  return false;
}

function sniff(b: Uint8Array): "png" | "jpg" | "webp" | "gif" | null {
  if (b.length < 12) return null;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return "gif";
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "webp";
  return null;
}

const text = (v: FormDataEntryValue | null, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const link = (v: FormDataEntryValue | null) => {
  const s = text(v, 200);
  return /^https:\/\/[^\s<>"']+$/.test(s) ? s : "";
};
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function POST(req: Request) {
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "local";
  if (limited(ip)) return bad("Too many uploads. Try again in a few minutes.", 429);
  if (Number(req.headers.get("content-length") || 0) > MAX_IMAGE + 64 * 1024) return bad("Image is larger than 4 MB.", 413);

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return bad("Invalid form data.");
  }
  const name = text(form.get("name"), 64);
  const symbol = text(form.get("symbol"), 16);
  if (!name || !symbol) return bad("Name and symbol are required.");
  if (new TextEncoder().encode(name).length > 64 || new TextEncoder().encode(symbol).length > 16) return bad("Name or symbol is too long.");

  const site = cfg.siteUrl || new URL(req.url).origin;
  let image = "";
  const file = form.get("image");
  if (file && typeof file !== "string" && file.size > 0) {
    if (file.size > MAX_IMAGE) return bad("Image is larger than 4 MB.", 413);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const ext = sniff(bytes);
    if (!ext) return bad("Image must be a PNG, JPG, WEBP or GIF file.");
    const sha = createHash("sha256").update(bytes).digest("hex");
    mkdirSync(uploadDir(), { recursive: true });
    const path = join(uploadDir(), `${sha}.${ext}`);
    if (!existsSync(path)) writeFileSync(path, bytes);
    image = `${site}/u/${sha}.${ext}`;
  }

  const meta = JSON.stringify({ name, symbol, description: text(form.get("description"), 600), image, website: link(form.get("website")), x: link(form.get("x")) });
  const sha = createHash("sha256").update(meta).digest("hex");
  mkdirSync(uploadDir(), { recursive: true });
  const path = join(uploadDir(), `${sha}.json`);
  if (!existsSync(path)) writeFileSync(path, meta);
  const uri = `${site}/u/${sha}.json`;
  if (new TextEncoder().encode(uri).length > 256) return bad("Metadata URI is longer than 256 bytes.", 500);
  return NextResponse.json({ uri, image: image ? image.slice(site.length) : null });
}
