import { NextResponse } from "next/server";
import { getToken } from "@/lib/server/indexer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_: Request, { params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return NextResponse.json({ error: "invalid address" }, { status: 400 });
  const t = await getToken(address);
  if (!t) return NextResponse.json({ error: "unknown token" }, { status: 404 });
  return NextResponse.json(t, { headers: { "Cache-Control": "no-store" } });
}
