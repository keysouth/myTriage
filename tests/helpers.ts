import { PGlite } from "@electric-sql/pglite";
import { readdir, readFile } from "node:fs/promises";
import type { Db } from "@/lib/db-types";

/** A fresh in-memory Postgres with every migration applied. */
export async function testDb(): Promise<Db & { pg: PGlite }> {
  const pg = new PGlite();
  const dir = new URL("../db/migrations/", import.meta.url);
  for (const f of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) {
    await pg.exec(await readFile(new URL(f, dir), "utf8"));
  }
  return {
    pg,
    async query(text, params = []) {
      return (await pg.query(text, params)).rows as never;
    },
  };
}
