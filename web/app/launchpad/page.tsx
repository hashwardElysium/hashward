import type { Metadata } from "next";
import Explore from "@/components/launchpad/Explore";

export const metadata: Metadata = { title: "Launchpad" };

export default function Page() {
  return <Explore />;
}
