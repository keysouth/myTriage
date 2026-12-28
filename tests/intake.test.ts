import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { saveAndQueue, recentMessages } from "@/lib/intake";
import { testDb } from "./helpers";

const msg = (externalId = randomUUID(), rawBody = '{"name":"Test","message":"No heat"}') => ({
  source: "form" as const, externalId, rawBody, contentType: "application/json",
});

describe("saveAndQueue", () => {
  it("saves the body exactly as it arrived and queues one job", async () => {
    const db = await testDb();
    const raw = '{ "name":"Ana",  "message":"Boiler  leaking\\n" }';
    const r = await saveAndQueue(db, msg(randomUUID(), raw));
    expect(r.duplicate).toBe(false);
    const [m] = await db.query<{ raw_body: string }>("select raw_body from messages where id = $1", [r.id]);
    expect(m.raw_body).toBe(raw);
    const jobs = await db.query<{ status: string }>("select status from jobs where message_id = $1", [r.id]);
    expect(jobs).toEqual([{ status: "queued" }]);
  });

  it("ignores the same message sent twice (Req1-R3)", async () => {
    const db = await testDb();
    const id = randomUUID();
    const a = await saveAndQueue(db, msg(id));
    const b = await saveAndQueue(db, msg(id));
    expect(b).toEqual({ id: a.id, duplicate: true });
    expect(await db.query("select 1 from messages")).toHaveLength(1);
    expect(await db.query("select 1 from jobs")).toHaveLength(1);
  });

  it("treats the same ID from different sources as different messages", async () => {
    const db = await testDb();
    const id = randomUUID();
    await saveAndQueue(db, msg(id));
    await saveAndQueue(db, { ...msg(id), source: "email" });
    expect(await db.query("select 1 from messages")).toHaveLength(2);
  });

  it("loses none of 100 sends (Req1-R1)", async () => {
    const db = await testDb();
    await Promise.all(Array.from({ length: 100 }, () => saveAndQueue(db, msg())));
    expect(await recentMessages(db, 500)).toHaveLength(100);
    expect(await db.query("select 1 from jobs where status = 'queued'")).toHaveLength(100);
  });
});
