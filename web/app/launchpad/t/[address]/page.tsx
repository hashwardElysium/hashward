import type { Metadata } from "next";
import TokenPage from "@/components/launchpad/TokenPage";

export const metadata: Metadata = { title: "Token" };

export default async function Page({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  return <TokenPage address={address} />;
}
