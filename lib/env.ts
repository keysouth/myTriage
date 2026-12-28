export type AppEnv = "test" | "live";

export function appEnv(): AppEnv {
  const v = process.env.APP_ENV;
  if (v !== "test" && v !== "live") {
    throw new Error('APP_ENV must be "test" or "live"');
  }
  return v;
}

export function databaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  return url;
}
