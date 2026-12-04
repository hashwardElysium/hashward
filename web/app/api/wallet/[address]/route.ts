import { NextResponse } from "next/server";
import { getWallet } from "@/lib/server/indexer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_: Request, { params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return NextResponse.json({ error: "invalid address" }, { status: 400 });
  try {
    const w = await getWallet(address);
    if (!w) return NextResponse.json({ error: "not live" }, { status: 503 });
    return NextResponse.json(w, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "could not read the chain" }, { status: 502 });
  }
}
