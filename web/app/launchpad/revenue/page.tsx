import type { Metadata } from "next";
import Revenue from "@/components/launchpad/Revenue";

export const metadata: Metadata = { title: "Revenue" };

export default function Page() {
  return <Revenue />;
}
