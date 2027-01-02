"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

/** The top navigation, with the current page marked. */
export default function NavLinks({ queued }: { queued: number }) {
  const path = usePathname();
  const tab = useSearchParams().get("tab");
  const links = [
    { href: "/review", label: "Review queue", on: path === "/review" && tab !== "log", count: queued },
    { href: "/review?tab=log", label: "Decision log", on: path === "/review" && tab === "log" },
    { href: "/messages", label: "All messages", on: path.startsWith("/messages") },
  ];
  return (
    <nav className="topnav" aria-label="Main">
      {links.map((l) => (
        <Link key={l.href} href={l.href} aria-current={l.on ? "page" : undefined}>
          {l.label}{l.count !== undefined ? <span className="count">{l.count}</span> : null}
        </Link>
      ))}
    </nav>
  );
}
