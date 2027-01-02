import { createHash, randomBytes } from "node:crypto";
import type { Db } from "./db-types.ts";

export type Role = "manager" | "viewer";
export interface Staff {
  id: string;
  email: string;
  name: string | null;
  role: Role;
}

export const LINK_MINUTES = 15;
export const SESSION_DAYS = 14;

const hash = (secret: string) => createHash("sha256").update(secret).digest("hex");
const newSecret = () => randomBytes(32).toString("base64url");

/** Adds or updates an invited staff member (Req7-R2). */
export async function invite(db: Db, email: string, role: Role, name: string | null = null): Promise<Staff> {
  const [s] = await db.query<Staff>(
    `insert into staff (email, role, name) values (lower($1), $2, $3)
     on conflict (email) do update set role = excluded.role, name = coalesce(excluded.name, staff.name), active = true
     returning id, email, name, role`,
    [email.trim(), role, name],
  );
  return s;
}

/**
 * Emails a one-time sign-in link, but only to invited, active staff. The caller shows
 * the same message either way, so the form doesn't reveal who is invited.
 */
export async function requestLoginLink(
  db: Db, email: string, baseUrl: string, send: (to: string, url: string) => Promise<void>,
): Promise<void> {
  const [s] = await db.query<{ id: string; email: string }>(
    `select id, email from staff where email = lower($1) and active`, [email.trim()]);
  if (!s) return;
  const token = newSecret();
  await db.query(
    `insert into login_tokens (token_hash, staff_id, expires_at) values ($1, $2, now() + make_interval(mins => $3))`,
    [hash(token), s.id, LINK_MINUTES],
  );
  await send(s.email, `${baseUrl.replace(/\/$/, "")}/login/verify?token=${encodeURIComponent(token)}`);
}

/** Uses up a sign-in link and starts a session. Returns the session ID for the cookie, or null. */
export async function signInWithToken(db: Db, token: string): Promise<string | null> {
  const [t] = await db.query<{ staff_id: string }>(
    `update login_tokens t set used_at = now()
       from staff s
      where t.token_hash = $1 and t.used_at is null and t.expires_at > now()
        and s.id = t.staff_id and s.active
      returning t.staff_id`,
    [hash(token)],
  );
  if (!t) return null;
  const id = newSecret();
  await db.query(
    `insert into sessions (id_hash, staff_id, expires_at) values ($1, $2, now() + make_interval(days => $3))`,
    [hash(id), t.staff_id, SESSION_DAYS],
  );
  return id;
}

/** The signed-in staff member for a session cookie, or null if it is unknown, expired or the person was removed. */
export async function staffForSession(db: Db, sessionId: string | undefined): Promise<Staff | null> {
  if (!sessionId) return null;
  const [s] = await db.query<Staff>(
    `select s.id, s.email, s.name, s.role from sessions x join staff s on s.id = x.staff_id
      where x.id_hash = $1 and x.expires_at > now() and s.active`,
    [hash(sessionId)],
  );
  return s ?? null;
}

export async function endSession(db: Db, sessionId: string | undefined) {
  if (sessionId) await db.query(`delete from sessions where id_hash = $1`, [hash(sessionId)]);
}
