import { randomUUID } from "node:crypto";
import { PROMPT_VERSION } from "@/lib/prompt";
import { describe, expect, it } from "vitest";
import type { LabelProvider } from "@/lib/ai/provider";
import { saveAndQueue } from "@/lib/intake";
import { MAX_ATTEMPTS, runJobs } from "@/lib/worker";
import { testDb } from "./helpers";

const answer = {
  type: "Repair", urgency: "Urgent", reason: 'Says "no heat".',
  name: "Evelyn", phone: "555-0109", address: "6 Spruce Hill Rd", problem: "Furnace stopped working",
};
const ok: LabelProvider = { model: "fake", complete: async () => answer };
const down: LabelProvider = { model: "fake", complete: async () => { throw new Error("timeout"); } };

async function setup(message = "No heat since last night. Evelyn, 6 Spruce Hill Rd, 555-0109.") {
  const db = await testDb();
  const raw = JSON.stringify({ submission_id: randomUUID(), name: "Evelyn Hart", email: "ehart@example.com", message });
  const { id } = await saveAndQueue(db, { source: "form", externalId: randomUUID(), rawBody: raw, contentType: "application/json" });
  return { db, id };
}
const labels = (db: Awaited<ReturnType<typeof testDb>>) =>
  db.query<Record<string, unknown>>("select * from labels order by id");
const job = async (db: Awaited<ReturnType<typeof testDb>>) =>
  (await db.query<{ status: string; attempts: number; last_error: string | null }>("select status, attempts, last_error from jobs"))[0];

describe("runJobs", () => {
  it("labels a queued message and records the prompt version and model (Req2-R7)", async () => {
    const { db, id } = await setup();
    expect(await runJobs(db, ok)).toEqual({ labeled: 1, retrying: 0, set_aside: 0 });
    const [l] = await labels(db);
    expect(l).toMatchObject({
      message_id: id, type: "Repair", urgency: "Urgent", prompt_version: PROMPT_VERSION, model: "fake",
      // The form's own name wins over the AI's; the address comes from the message.
      contact_name: "Evelyn Hart", contact_email: "ehart@example.com", contact_phone: "555-0109",
      contact_address: "6 Spruce Hill Rd", problem: "Furnace stopped working",
    });
    expect(l.safety).toEqual([{ rule: "no heat", matched: "No heat" }]);
    expect((await job(db)).status).toBe("done");
    expect(await runJobs(db, ok)).toEqual({ labeled: 0, retrying: 0, set_aside: 0 });
  });

  it("when the AI is down, saves the safety-rules label once and retries later", async () => {
    const { db } = await setup();
    expect(await runJobs(db, down)).toEqual({ labeled: 0, retrying: 1, set_aside: 0 });
    const [l] = await labels(db);
    expect(l).toMatchObject({ type: null, urgency: "Urgent", review: ["ai_unavailable"], error: "timeout" });
    expect(await job(db)).toMatchObject({ status: "queued", attempts: 1, last_error: "timeout" });
    // Not due yet, so nothing runs.
    expect(await runJobs(db, ok)).toEqual({ labeled: 0, retrying: 0, set_aside: 0 });
    // Once due, the AI label is added and becomes the current one.
    await db.query("update jobs set run_after = now()");
    expect(await runJobs(db, ok)).toEqual({ labeled: 1, retrying: 0, set_aside: 0 });
    expect((await labels(db)).map((r) => r.type)).toEqual([null, "Repair"]);
  });

  it(`sets a job aside after ${MAX_ATTEMPTS} failed attempts`, async () => {
    const { db } = await setup();
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      await db.query("update jobs set run_after = now()");
      await runJobs(db, down);
    }
    expect(await job(db)).toMatchObject({ status: "set_aside", attempts: MAX_ATTEMPTS });
    expect(await labels(db)).toHaveLength(1);
  });

  it("with the AI switched off, labels by safety rules alone and finishes", async () => {
    const { db } = await setup();
    expect(await runJobs(db, null)).toEqual({ labeled: 1, retrying: 0, set_aside: 0 });
    expect((await labels(db))[0]).toMatchObject({ urgency: "Urgent", review: ["ai_unavailable"], model: null });
  });

  it("takes a job stuck in 'running' after a crash", async () => {
    const { db } = await setup();
    await db.query("update jobs set status = 'running', locked_at = now() - interval '10 minutes'");
    expect((await runJobs(db, ok)).labeled).toBe(1);
  });

  it("sets aside a message it cannot read", async () => {
    const db = await testDb();
    await saveAndQueue(db, { source: "form", externalId: randomUUID(), rawBody: "{}", contentType: "application/json" });
    expect((await runJobs(db, ok)).set_aside).toBe(1);
    expect((await job(db)).last_error).toMatch(/^Can't read message/);
  });

  it("runs only the named message's job when given one", async () => {
    const a = await setup();
    const raw = JSON.stringify({ submission_id: randomUUID(), name: "B", phone: "555-0100", message: "Quote please" });
    await saveAndQueue(a.db, { source: "form", externalId: randomUUID(), rawBody: raw, contentType: "application/json" });
    expect((await runJobs(a.db, ok, { messageId: a.id })).labeled).toBe(1);
    expect(await a.db.query("select 1 from jobs where status = 'queued'")).toHaveLength(1);
  });
});
