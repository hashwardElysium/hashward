"use client";
import Link from "next/link";

export default function SubNav({ active }: { active: "explore" | "launch" | "revenue" | null }) {
  return (
    <nav className="subnav" aria-label="Launchpad">
      <Link href="/launchpad" className={active === "explore" ? "on" : ""}>Explore</Link>
      <Link href="/launchpad/launch" className={active === "launch" ? "on" : ""}>Launch a token</Link>
      <Link href="/launchpad/revenue" className={active === "revenue" ? "on" : ""}>Revenue</Link>
    </nav>
  );
}
