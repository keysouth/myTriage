// Applies db/migrations/*.sql in name order, once each.
// Usage: npm run migrate  (reads APP_ENV and DATABASE_URL from the environment or .env.local)
import { readdir, readFile } from "node:fs/promises";
import postgres from "postgres";

const env = process.env.APP_ENV;
const url = process.env.DATABASE_URL;
if (env !== "test" && env !== "live") throw new Error('APP_ENV must be "test" or "live"');
if (!url) throw new Error("DATABASE_URL is not set");

const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
const dir = new URL("../db/migrations/", import.meta.url);
try {
  await sql`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`;
  const done = new Set((await sql`select name from schema_migrations`).map((r) => r.name));
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    if (done.has(f)) continue;
    const text = await readFile(new URL(f, dir), "utf8");
    await sql.begin(async (tx) => {
      await tx.unsafe(text);
      await tx`insert into schema_migrations (name) values (${f})`;
    });
    console.log(`[${env}] applied ${f}`);
  }
  console.log(`[${env}] database is up to date`);
} finally {
  await sql.end();
}
