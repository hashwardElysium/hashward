// Serves uploaded, content-addressed files. Names are strictly validated: no path can escape the folder.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { uploadDir } from "@/lib/server/indexer";

export const runtime = "nodejs";

const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif", json: "application/json; charset=utf-8" };

export async function GET(_: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  const m = /^([0-9a-f]{64})\.(png|jpg|webp|gif|json)$/.exec(file);
  if (!m) return new Response("Not found", { status: 404 });
  try {
    const body = await readFile(join(uploadDir(), file));
    return new Response(new Uint8Array(body), {
      headers: {
        "Content-Type": TYPES[m[2]],
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
