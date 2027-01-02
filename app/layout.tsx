import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { db } from "@/lib/db";
import { queueCount, shadowMode } from "@/lib/review";
import { currentStaff } from "@/lib/session";
import { signOut } from "./actions";
import NavLinks from "./NavLinks";
import "./globals.css";

export const metadata = { title: "Quillmoor Request Triage" };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const env = process.env.APP_ENV ?? "unset";
  const staff = await currentStaff();
  const queued = staff ? await queueCount(db()) : 0;
  return (
    <html lang="en">
      <body suppressHydrationWarning>
        <header className="topbar">
          <div className="topbar-inner">
            <Link href={staff ? "/review" : "/login"} className="brand">
              <b>Quillmoor Home Services</b><span>Request triage</span>
            </Link>
            <span className={`env ${env === "live" ? "live" : ""}`}>{env === "live" ? "LIVE" : env === "test" ? "TEST" : "APP_ENV NOT SET"}</span>
            {staff ? (
              <>
                <Suspense fallback={null}><NavLinks queued={queued} /></Suspense>
                <div className="who">
                  <span>{staff.name ?? staff.email} · {staff.role === "manager" ? "Office manager" : "View only"}</span>
                  <form action={signOut}><button>Sign out</button></form>
                </div>
              </>
            ) : null}
          </div>
        </header>
        {staff && shadowMode() ? (
          <div className="notice"><strong>Trial mode is on:</strong> every message waits for review before it goes to the CRM. Safety-rule urgents still post to #urgent at once.</div>
        ) : null}
        {children}
      </body>
    </html>
  );
}
