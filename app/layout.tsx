import Link from "next/link";
import type { ReactNode } from "react";
import { currentStaff } from "@/lib/session";
import { signOut } from "./actions";

export const metadata = { title: "myTriage" };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const env = process.env.APP_ENV ?? "unset";
  const staff = await currentStaff();
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", margin: 0 }}>
        <div
          style={{
            padding: "6px 16px",
            fontWeight: 600,
            color: "#fff",
            background: env === "live" ? "#b60205" : "#1d76db",
            display: "flex",
            gap: 16,
            alignItems: "center",
          }}
        >
          <span>{env === "live" ? "LIVE" : env === "test" ? "TEST" : "APP_ENV NOT SET"} setup</span>
          {staff ? (
            <>
              <Link href="/review" style={{ color: "#fff" }}>Review</Link>
              <Link href="/messages" style={{ color: "#fff" }}>All messages</Link>
              <span style={{ marginLeft: "auto", fontWeight: 400 }}>{staff.name ?? staff.email} ({staff.role})</span>
              <form action={signOut}><button>Sign out</button></form>
            </>
          ) : null}
        </div>
        <main style={{ maxWidth: 1100, margin: "24px auto", padding: "0 16px" }}>{children}</main>
      </body>
    </html>
  );
}
