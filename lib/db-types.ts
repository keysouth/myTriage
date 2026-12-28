/** The one thing the app needs from a database. Kept tiny so tests can use an
 *  in-memory Postgres and production can use any Postgres driver. */
export interface Db {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
}
