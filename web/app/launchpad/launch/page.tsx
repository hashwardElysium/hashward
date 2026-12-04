import type { Metadata } from "next";
import LaunchForm from "@/components/launchpad/LaunchForm";

export const metadata: Metadata = { title: "Launch a token" };

export default function Page() {
  return <LaunchForm />;
}
