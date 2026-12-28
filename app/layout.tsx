import type { ReactNode } from "react";

export const metadata = { title: "myTriage" };

export default function RootLayout({ children }: { children: ReactNode }) {
  const env = process.env.APP_ENV ?? "unset";
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", margin: 0 }}>
        <div
          style={{
            padding: "6px 16px",
            fontWeight: 600,
            color: "#fff",
            background: env === "live" ? "#b60205" : "#1d76db",
          }}
        >
          {env === "live" ? "LIVE" : env === "test" ? "TEST" : "APP_ENV NOT SET"} setup
        </div>
        <main style={{ maxWidth: 900, margin: "24px auto", padding: "0 16px" }}>{children}</main>
      </body>
    </html>
  );
}
