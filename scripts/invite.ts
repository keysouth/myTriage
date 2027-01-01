// Invites a staff member (Req7-R2). Usage: npm run invite -- <email> <manager|viewer> [name]
// Running it again changes the role or re-activates the person. To remove someone:
//   update staff set active = false where email = '...';
import postgres from "postgres";
import { invite, type Role } from "../lib/auth.ts";

const [email, role, ...name] = process.argv.slice(2);
if (!email?.includes("@") || (role !== "manager" && role !== "viewer")) {
  console.error("Usage: npm run invite -- <email> <manager|viewer> [name]");
  process.exit(1);
}
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
const sql = postgres(url, { max: 1, prepare: false });
try {
  const db = { query: async (t: string, p: unknown[] = []) => (await sql.unsafe(t, p as never[])) as never };
  const s = await invite(db, email, role as Role, name.join(" ") || null);
  console.log(`[${process.env.APP_ENV}] invited ${s.email} as ${s.role}`);
} finally {
  await sql.end();
}
