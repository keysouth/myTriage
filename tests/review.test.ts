import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { LabelProvider } from "@/lib/ai/provider";
import { endSession, invite, requestLoginLink, signInWithToken, staffForSession } from "@/lib/auth";
import { saveAndQueue } from "@/lib/intake";
import { decide, decisionLog, finalLabel, reviewQueue } from "@/lib/review";
import { runJobs } from "@/lib/worker";
import { testDb } from "./helpers";

type TestDb = Awaited<ReturnType<typeof testDb>>;

describe("staff sign-in (Req7-R2)", () => {
  async function linkFor(db: TestDb, email: string) {
    const sent: { to: string; url: string }[] = [];
    await requestLoginLink(db, email, "https://triage.test/", async (to, url) => { sent.push({ to, url }); });
    return sent;
  }
  const tokenOf = (url: string) => new URL(url).searchParams.get("token")!;

  it("sends a one-time link only to invited staff", async () => {
    const db = await testDb();
    await invite(db, "Manager@Quillmoor.test", "manager", "Maya");
    expect(await linkFor(db, "stranger@example.com")).toEqual([]);
    const [m] = await linkFor(db, " manager@quillmoor.test ");
    expect(m.to).toBe("manager@quillmoor.test");
    expect(m.url).toMatch(/^https:\/\/triage\.test\/login\/verify\?token=/);
  });

  it("signs in once per link, and the session can be ended", async () => {
    const db = await testDb();
    await invite(db, "viewer@quillmoor.test", "viewer");
    const [m] = await linkFor(db, "viewer@quillmoor.test");
    const sid = await signInWithToken(db, tokenOf(m.url));
    expect(sid).toBeTruthy();
    expect(await signInWithToken(db, tokenOf(m.url))).toBeNull();
    expect(await staffForSession(db, sid!)).toMatchObject({ email: "viewer@quillmoor.test", role: "viewer" });
    await endSession(db, sid!);
    expect(await staffForSession(db, sid!)).toBeNull();
  });

  it("refuses expired links, made-up tokens and removed staff", async () => {
    const db = await testDb();
    const s = await invite(db, "old@quillmoor.test", "viewer");
    const [m] = await linkFor(db, "old@quillmoor.test");
    await db.query("update login_tokens set expires_at = now() - interval '1 minute'");
    expect(await signInWithToken(db, tokenOf(m.url))).toBeNull();
    expect(await signInWithToken(db, "made-up")).toBeNull();

    const [m2] = await linkFor(db, "old@quillmoor.test");
    const sid = await signInWithToken(db, tokenOf(m2.url));
    await db.query("update staff set active = false where id = $1", [s.id]);
    expect(await staffForSession(db, sid!)).toBeNull();
    expect(await linkFor(db, "old@quillmoor.test")).toEqual([]);
  });

  it("keeps only hashes of links and sessions in the database", async () => {
    const db = await testDb();
    await invite(db, "m@quillmoor.test", "manager");
    const [m] = await linkFor(db, "m@quillmoor.test");
    const token = tokenOf(m.url);
    const sid = await signInWithToken(db, token);
    const dump = JSON.stringify([await db.query("select * from login_tokens"), await db.query("select * from sessions")]);
    expect(dump).not.toContain(token);
    expect(dump).not.toContain(sid);
  });
});

// --- review queue and decision log ---

const answer = (type: string, urgency: string) => ({
  type, urgency, reason: "Because.", name: null, phone: null, address: null, problem: "Something",
});
const ai = (type: string, urgency: string): LabelProvider => ({ model: "fake", complete: async () => answer(type, urgency) });

async function message(db: TestDb, provider: LabelProvider | null, text = "The kitchen tap drips.", ago = "0 minutes") {
  const raw = JSON.stringify({ submission_id: randomUUID(), name: "Pat", email: `${randomUUID()}@example.com`, message: text });
  const { id } = await saveAndQueue(db, { source: "form", externalId: randomUUID(), rawBody: raw, contentType: "application/json" });
  await db.query(`update messages set received_at = now() - $2::interval where id = $1`, [id, ago]);
  await runJobs(db, provider, { messageId: id });
  return id;
}

describe("review queue (Req6)", () => {
  const before = process.env.SHADOW_MODE;
  afterEach(() => { process.env.SHADOW_MODE = before; });

  it("holds only messages that need a person when shadow mode is off, each with its reason", async () => {
    process.env.SHADOW_MODE = "off";
    const db = await testDb();
    await message(db, ai("Repair", "Non-urgent"));
    const other = await message(db, ai("Other", "Non-urgent"), "We sell SEO services.");
    const q = await reviewQueue(db);
    expect(q.map((i) => i.id)).toEqual([other]);
    expect(q[0].review).toEqual(["other"]);
  });

  it("holds every message in shadow mode (Req6-R5)", async () => {
    process.env.SHADOW_MODE = "on";
    const db = await testDb();
    const id = await message(db, ai("Repair", "Non-urgent"));
    expect(await reviewQueue(db)).toMatchObject([{ id, review: ["shadow_mode"] }]);
  });

  it("puts urgent items first, then the oldest (Req6-R3)", async () => {
    process.env.SHADOW_MODE = "on";
    const db = await testDb();
    const oldQuote = await message(db, ai("Quote", "Non-urgent"), "Quote for a heat pump.", "3 hours");
    const newUrgent = await message(db, ai("Repair", "Urgent"), "Water is pouring through the ceiling.", "1 minute");
    const oldUrgent = await message(db, ai("Repair", "Urgent"), "Sparks from the outlet.", "2 hours");
    const newQuote = await message(db, ai("Quote", "Non-urgent"), "Quote for a new panel.", "5 minutes");
    expect((await reviewQueue(db)).map((i) => i.id)).toEqual([oldUrgent, newUrgent, oldQuote, newQuote]);
  });

  it("shows set-aside messages too, so nothing waits unseen", async () => {
    process.env.SHADOW_MODE = "off";
    const db = await testDb();
    const { id } = await saveAndQueue(db, { source: "form", externalId: randomUUID(), rawBody: "not json", contentType: "application/json" });
    await runJobs(db, ai("Repair", "Non-urgent"), { messageId: id });
    expect(await reviewQueue(db)).toMatchObject([{ id, review: ["set_aside"], label_id: null }]);
  });
});

describe("decisions and the log (Req6-R4, Req7-R4, Req7-R6)", () => {
  it("approving or correcting takes the item off the queue and is logged with the AI's label", async () => {
    process.env.SHADOW_MODE = "on";
    const db = await testDb();
    const maya = await invite(db, "maya@quillmoor.test", "manager", "Maya");
    const a = await message(db, ai("Repair", "Non-urgent"));
    const b = await message(db, ai("Quote", "Non-urgent"), "Nobody called me back about my quote. I'll go elsewhere.");

    await decide(db, { messageId: a, staffId: maya.id, action: "approve", type: null, urgency: "Urgent", note: null });
    await decide(db, { messageId: b, staffId: maya.id, action: "correct", type: "Complaint", urgency: "Urgent", note: "Unanswered quote: about to leave" });

    expect(await reviewQueue(db)).toEqual([]);
    expect(await finalLabel(db, a)).toEqual({ type: "Repair", urgency: "Non-urgent", decided: true });
    expect(await finalLabel(db, b)).toEqual({ type: "Complaint", urgency: "Urgent", decided: true });

    const log = await decisionLog(db);
    expect(log[0]).toMatchObject({
      message_id: b, action: "correct", type: "Complaint", urgency: "Urgent", staff: "Maya",
      ai_type: "Quote", ai_urgency: "Non-urgent", note: "Unanswered quote: about to leave",
    });
    expect(log[1]).toMatchObject({ message_id: a, action: "approve", type: "Repair", urgency: "Non-urgent" });
  });

  it("refuses an approval with nothing to approve, and bad values", async () => {
    const db = await testDb();
    const maya = await invite(db, "maya@quillmoor.test", "manager");
    const id = await message(db, null); // AI off: no type
    await expect(decide(db, { messageId: id, staffId: maya.id, action: "approve", type: null, urgency: "Urgent", note: null })).rejects.toThrow(/no complete label/);
    await expect(decide(db, { messageId: id, staffId: maya.id, action: "correct", type: "Emergency", urgency: "Urgent", note: null })).rejects.toThrow(/type/);
    await decide(db, { messageId: id, staffId: maya.id, action: "correct", type: "Repair", urgency: "Non-urgent", note: null });
  });

  it("never lets a log entry be changed or deleted", async () => {
    const db = await testDb();
    const maya = await invite(db, "maya@quillmoor.test", "manager");
    const id = await message(db, ai("Repair", "Non-urgent"));
    await decide(db, { messageId: id, staffId: maya.id, action: "approve", type: null, urgency: "Non-urgent", note: null });
    await expect(db.query("update decisions set urgency = 'Urgent'")).rejects.toThrow(/append-only/);
    await expect(db.query("delete from decisions")).rejects.toThrow(/append-only/);
  });
});
