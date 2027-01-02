import postgres from "postgres";
import { databaseUrl } from "./env";
import type { Db } from "./db-types";

let client: ReturnType<typeof postgres> | undefined;

/** Shared Postgres connection for the app (server side only). */
export function db(): Db {
  client ??= postgres(databaseUrl(), { max: 5, prepare: false });
  const sql = client;
  return {
    async query(text, params = []) {
      return (await sql.unsafe(text, params as never[])) as never;
    },
  };
}
