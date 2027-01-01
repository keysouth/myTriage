import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { staffForSession, type Staff, SESSION_DAYS } from "./auth.ts";
import { db } from "./db.ts";

export const SESSION_COOKIE = "mytriage_session";

/** The app's own address, used in sign-in links and Slack posts. */
export function appUrl(): string {
  return (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
}

export async function setSessionCookie(id: string) {
  (await cookies()).set(SESSION_COOKIE, id, {
    httpOnly: true,
    secure: appUrl().startsWith("https://"),
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_DAYS * 24 * 60 * 60,
  });
}

export async function sessionId(): Promise<string | undefined> {
  return (await cookies()).get(SESSION_COOKIE)?.value;
}

/** The signed-in staff member, checked against the database once per request. */
export const currentStaff = cache(async (): Promise<Staff | null> => staffForSession(db(), await sessionId()));

/** For every page and action that shows or changes customer data (Req7-R2). */
export async function requireStaff(): Promise<Staff> {
  const s = await currentStaff();
  if (!s) redirect("/login");
  return s;
}

/** Only the office manager approves and corrects. */
export async function requireManager(): Promise<Staff> {
  const s = await requireStaff();
  if (s.role !== "manager") throw new Error("Only the office manager can do this");
  return s;
}
