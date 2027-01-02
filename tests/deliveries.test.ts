import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LabelProvider } from "@/lib/ai/provider";
import { invite } from "@/lib/auth";
import { compareFields, CrmRetryable, type ContactFields, type Crm, type CrmContact } from "@/lib/crm";
import { pickCrmContact, resolveConflict, runDeliveries, type Connectors } from "@/lib/deliveries";
import { saveAndQueue } from "@/lib/intake";
import { decide, reviewQueue } from "@/lib/review";
import { hidePhones, renderPost, townOf, type Chat } from "@/lib/slack";
import { runJobs } from "@/lib/worker";
import { testDb } from "./helpers";

type TestDb = Awaited<ReturnType<typeof testDb>>;

// --- stand-ins for HubSpot and Slack ---

function fakeCrm(seed: CrmContact[] = []) {
  const contacts = new Map(seed.map((c) => [c.id, { ...c }]));
  const notes = new Map<string, { contactId: string; body: string }>();
  let next = 100;
  const state = { contacts, notes, down: false, calls: 0 };
  const guard = () => { state.calls++; if (state.down) throw new CrmRetryable("HubSpot 503"); };
  const digits = (p: string | null) => (p ?? "").replace(/\D/g, "").replace(/^1(\d{10})$/, "$1");
  const crm: Crm = {
    async findContacts({ phone, email }) {
      guard();
      const all = [...contacts.values()];
      const byPhone = phone ? all.filter((c) => c.phone && digits(c.phone) === digits(phone)) : [];
      if (byPhone.length) return byPhone;
      return email ? all.filter((c) => c.email?.toLowerCase() === email.toLowerCase()) : [];
    },
    async getContact(id) { guard(); return contacts.get(id) ?? null; },
    async createContact(f: ContactFields) {
      guard();
      const c = { id: String(next++), name: f.name ?? null, email: f.email ?? null, phone: f.phone ?? null, address: f.address ?? null };
      contacts.set(c.id, c);
      return c;
    },
    async updateContact(id, f) { guard(); Object.assign(contacts.get(id)!, f); },
    async createNote(contactId, body) { guard(); const id = `n${next++}`; notes.set(id, { contactId, body }); return id; },
    async updateNote(id, body) { guard(); notes.get(id)!.body = body; },
  };
  return { crm, state };
}

function fakeChat() {
  const posts: { channel: string; ts: string; text: string; edits: number }[] = [];
  const state = { posts, down: false };
  const chat: Chat = {
    async post(channel, text) {
      if (state.down) throw new Error("Slack service_unavailable");
      const p = { channel: "C0URGENT", ts: `${posts.length + 1}.000`, text, edits: 0 };
      posts.push(p);
      return { channel: p.channel, ts: p.ts };
    },
    async update(channel, ts, text) {
      const p = posts.find((x) => x.channel === channel && x.ts === ts)!;
      p.text = text;
      p.edits++;
    },
  };
  return { chat, state };
}

const ai = (type: string, urgency: string, contact: Partial<Record<"name" | "phone" | "address", string>> = {}): LabelProvider => ({
  model: "fake",
  complete: async () => ({ type, urgency, reason: "Because the customer said so.", name: null, phone: null, address: null, problem: "The problem", ...contact }),
});

interface Sender { name?: string; email?: string; phone?: string }
async function arrive(db: TestDb, provider: LabelProvider, text: string, from: Sender = {}) {
  const raw = JSON.stringify({ submission_id: randomUUID(), name: from.name ?? "Pat Lee", email: from.email ?? `${randomUUID()}@example.com`, phone: from.phone, message: text });
  const { id } = await saveAndQueue(db, { source: "form", externalId: randomUUID(), rawBody: raw, contentType: "application/json" });
  await runJobs(db, provider, { messageId: id });
  return id;
}

const delivery = async (db: TestDb, id: string, target: string) =>
  (await db.query<{ status: string; remote_id: string | null; last_error: string | null; hold_reason: string | null }>(
    `select status, remote_id, last_error, hold_reason from deliveries where message_id = $1 and target = $2`, [id, target]))[0];

let before: string | undefined;
beforeEach(() => { before = process.env.SHADOW_MODE; });
afterEach(() => { process.env.SHADOW_MODE = before; });

function setup(seed: CrmContact[] = []) {
  const crm = fakeCrm(seed);
  const slack = fakeChat();
  const c: Connectors = { crm: crm.crm, slack: { chat: slack.chat, urgentChannel: "#urgent" }, appUrl: "https://triage.test" };
  return { crm: crm.state, slack: slack.state, c };
}

describe("Slack alerts (Req5, Req6-R2)", () => {
  it("posts an urgent message with type, reason, name, town and a link, but no phone or full address (Req5-R1, R2)", async () => {
    process.env.SHADOW_MODE = "off";
    const db = await testDb();
    const { slack, c } = setup();
    const provider: LabelProvider = {
      model: "fake",
      complete: async () => ({ type: "Repair", urgency: "Urgent", reason: "Says \"call me at 555-010-0177, water is pouring in\".",
        name: "Rosa Diaz", phone: "555-010-0177", address: "12 Elm St, Springfield, IL 62704", problem: "Leak" }),
    };
    const id = await arrive(db, provider, "Water pouring through the ceiling! Call 555-010-0177. 12 Elm St, Springfield, IL 62704", { name: "Rosa Diaz" });
    await runDeliveries(db, c);
    expect(slack.posts).toHaveLength(1);
    const t = slack.posts[0].text;
    expect(t).toContain("*Repair*");
    expect(t).toContain("Rosa Diaz, Springfield");
    expect(t).toContain(`<https://triage.test/messages/${id}|Open the message>`);
    expect(t).toContain("Labeled automatically");
    expect(t).not.toMatch(/555|12 Elm/);
    expect((await delivery(db, id, "slack")).remote_id).toBe("C0URGENT:1.000");
  });

  it("posts nothing for a non-urgent message", async () => {
    process.env.SHADOW_MODE = "off";
    const db = await testDb();
    const { slack, c } = setup();
    await arrive(db, ai("Quote", "Non-urgent"), "Quote for a heat pump please.");
    await runDeliveries(db, c);
    expect(slack.posts).toEqual([]);
  });

  it("in shadow mode, posts a safety-rule urgent at once marked unreviewed, but holds an AI-only urgent (Req6-R2)", async () => {
    process.env.SHADOW_MODE = "on";
    const db = await testDb();
    const { slack, c } = setup();
    const gas = await arrive(db, ai("Repair", "Urgent"), "I smell gas in the basement.");
    await arrive(db, ai("Complaint", "Urgent"), "Third time the AC has failed. I want a refund.");
    await runDeliveries(db, c);
    expect(slack.posts).toHaveLength(1);
    expect(slack.posts[0].text).toContain("*Unreviewed*");
    expect(slack.posts[0].text).toContain("(gas)");
    expect((await delivery(db, gas, "slack")).status).toBe("done");
  });

  it("posts once per message, however often it runs or is retried (Req5-R4)", async () => {
    process.env.SHADOW_MODE = "off";
    const db = await testDb();
    const { slack, c } = setup();
    const id = await arrive(db, ai("Repair", "Urgent"), "Sparks from the outlet.");
    await runDeliveries(db, c);
    await db.query(`update deliveries set status = 'queued' where message_id = $1`, [id]); // as if run again
    await runDeliveries(db, c);
    await runDeliveries(db, c);
    expect(slack.posts).toHaveLength(1);
  });

  it("retries a failed post later, and the CRM still gets its note (Req4-R6)", async () => {
    process.env.SHADOW_MODE = "off";
    const db = await testDb();
    const { slack, crm, c } = setup();
    slack.down = true;
    const id = await arrive(db, ai("Repair", "Urgent"), "Sparks from the outlet.");
    expect(await runDeliveries(db, c)).toMatchObject({ retrying: 1, done: 1 });
    expect(crm.notes.size).toBe(1);
    expect(await delivery(db, id, "slack")).toMatchObject({ status: "queued", last_error: "Slack service_unavailable" });
    slack.down = false;
    await db.query(`update deliveries set run_after = now() where message_id = $1`, [id]);
    await runDeliveries(db, c);
    expect(slack.posts).toHaveLength(1);
  });

  it("the review decision posts an AI-only urgent, and a correction edits the post (Req6-R4, Req7-R5)", async () => {
    process.env.SHADOW_MODE = "on";
    const db = await testDb();
    const { slack, c } = setup();
    const maya = await invite(db, "maya@quillmoor.test", "manager", "Maya");
    const gas = await arrive(db, ai("Repair", "Urgent"), "Rotten egg smell near the furnace.");
    const refund = await arrive(db, ai("Complaint", "Urgent"), "Third time the AC has failed. I want a refund.");
    await runDeliveries(db, c);
    expect(slack.posts).toHaveLength(1);

    await decide(db, { messageId: refund, staffId: maya.id, action: "approve", type: null, urgency: "Urgent", note: null });
    await runDeliveries(db, c);
    expect(slack.posts).toHaveLength(2);
    expect(slack.posts[1].text).toContain("Reviewed by Maya");

    // The gas message turns out to be a false alarm: its post is marked, not deleted.
    await decide(db, { messageId: gas, staffId: maya.id, action: "correct", type: "Repair", urgency: "Non-urgent", note: "Sulfur smell from the water heater" });
    await runDeliveries(db, c);
    expect(slack.posts).toHaveLength(2);
    expect(slack.posts[0].text).toContain("Corrected: no longer urgent");
    expect(slack.posts[0].text).toContain("by Maya");
    expect(slack.posts[0].edits).toBe(1);
  });

  it("a correction that stays urgent replaces the AI's reason in the post with what was changed", async () => {
    process.env.SHADOW_MODE = "off";
    const db = await testDb();
    const { slack, c } = setup();
    const maya = await invite(db, "maya@quillmoor.test", "manager", "Maya");
    const id = await arrive(db, ai("Complaint", "Urgent"), "Tech came back but the AC is still not cooling.");
    await runDeliveries(db, c);
    expect(slack.posts[0].text).toContain("*Complaint*");
    await decide(db, { messageId: id, staffId: maya.id, action: "correct", type: "Repair", urgency: "Urgent", note: "A repair visit, not a complaint" });
    await runDeliveries(db, c);
    expect(slack.posts).toHaveLength(1);
    expect(slack.posts[0].edits).toBe(1);
    expect(slack.posts[0].text).toContain("*Urgent* · *Repair*");
    expect(slack.posts[0].text).toContain("Corrected by Maya from Complaint · Urgent. Note: A repair visit, not a complaint");
    expect(slack.posts[0].text).not.toContain("Because");
  });

  it("a correction to urgent posts to #urgent (Req7-R5)", async () => {
    process.env.SHADOW_MODE = "off";
    const db = await testDb();
    const { slack, c } = setup();
    const maya = await invite(db, "maya@quillmoor.test", "manager", "Maya");
    const id = await arrive(db, ai("Other", "Non-urgent"), "Hello?");
    await runDeliveries(db, c);
    await decide(db, { messageId: id, staffId: maya.id, action: "correct", type: "Complaint", urgency: "Urgent", note: null });
    await runDeliveries(db, c);
    expect(slack.posts).toHaveLength(1);
    expect(slack.posts[0].text).toContain("Reviewed by Maya (corrected)");
  });

  it("finds the town and hides phone numbers", () => {
    expect(townOf("12 Elm St, Springfield, IL 62704")).toBe("Springfield");
    expect(townOf("45 Oak Ave, Riverton")).toBe("Riverton");
    expect(townOf("45 Oak Ave, Riverton MA 01234")).toBe("Riverton");
    expect(townOf("45 Oak Ave")).toBeNull();
    expect(townOf(null)).toBeNull();
    expect(hidePhones("call (555) 010-0177 or +1 555.010.0178")).toBe("call [phone] or [phone]");
    expect(renderPost({ type: "Repair", urgency: "Urgent", reason: "<b>x</b> & y", name: null, town: null, link: "https://t/m/1", review: null, safetyRules: ["gas"], auto: false }))
      .toContain("&lt;b&gt;x&lt;/b&gt; &amp; y");
  });
});

describe("CRM records (Req4)", () => {
  it("creates a contact for a new customer and adds one note (Req4-R1)", async () => {
    process.env.SHADOW_MODE = "off";
    const db = await testDb();
    const { crm, c } = setup();
    const id = await arrive(db, ai("Repair", "Non-urgent", { address: "9 Birch Rd, Milton" }), "Tap drips at 9 Birch Rd, Milton.", { name: "Sam Park", email: "sam@example.com", phone: "555-010-0200" });
    await runDeliveries(db, c);
    expect([...crm.contacts.values()]).toEqual([{ id: "100", name: "Sam Park", email: "sam@example.com", phone: "555-010-0200", address: "9 Birch Rd, Milton" }]);
    const [note] = [...crm.notes.values()];
    expect(note.contactId).toBe("100");
    expect(note.body).toContain("myTriage: Repair, Non-urgent");
    expect(note.body).toContain("Reason: Because the customer said so.");
    expect(note.body).toContain("Summary: The problem");
    expect(note.body).toContain(`https://triage.test/messages/${id}`);
    const [cust] = await db.query<{ crm_id: string }>(`select c.crm_id from customers c join messages m on m.customer_id = c.id where m.id = $1`, [id]);
    expect(cust.crm_id).toBe("100");
  });

  it("adds a note to a returning customer's contact without creating another (Req4-R2)", async () => {
    process.env.SHADOW_MODE = "off";
    const db = await testDb();
    const { crm, c } = setup([{ id: "7", name: "Sam Park", email: "sam@example.com", phone: "(555) 010-0200", address: null }]);
    await arrive(db, ai("Repair", "Non-urgent"), "Tap drips.", { name: "Sam Park", phone: "+1 555 010 0200" });
    await arrive(db, ai("Billing", "Non-urgent"), "Invoice question.", { name: "Sam Park", phone: "555-010-0200" });
    await runDeliveries(db, c);
    expect(crm.contacts.size).toBe(1);
    expect([...crm.notes.values()].map((n) => n.contactId)).toEqual(["7", "7"]);
  });

  it("fills empty fields and flags a different value instead of overwriting (Req4-R3)", async () => {
    process.env.SHADOW_MODE = "off";
    const db = await testDb();
    const { crm, c } = setup([{ id: "7", name: "Sam Park", email: "sam@example.com", phone: null, address: "1 Old Rd, Milton" }]);
    const maya = await invite(db, "maya@quillmoor.test", "manager", "Maya");
    const id = await arrive(db, ai("Repair", "Non-urgent", { address: "22 New St, Milton" }), "We moved: tap drips at 22 New St, Milton.",
      { name: "Sam", email: "SAM@example.com", phone: "555-010-0200" });
    await runDeliveries(db, c);
    expect(crm.contacts.get("7")).toEqual({ id: "7", name: "Sam Park", email: "sam@example.com", phone: "555-010-0200", address: "1 Old Rd, Milton" });
    const conflicts = await db.query(`select field, crm_value, message_value, resolution from crm_conflicts where message_id = $1`, [id]);
    expect(conflicts).toEqual([{ field: "address", crm_value: "1 Old Rd, Milton", message_value: "22 New St, Milton", resolution: null }]);
    expect(await reviewQueue(db)).toMatchObject([{ id, review: ["crm_conflict"] }]);

    const [k] = await db.query<{ id: string }>(`select id::text from crm_conflicts where message_id = $1`, [id]);
    await resolveConflict(db, c.crm, k.id, maya.id, "replaced");
    expect(crm.contacts.get("7")!.address).toBe("22 New St, Milton");
    expect(await reviewQueue(db)).toEqual([]);
  });

  it("writes nothing when several CRM contacts match, until the manager picks one (Req4-R4)", async () => {
    process.env.SHADOW_MODE = "off";
    const db = await testDb();
    const { crm, c } = setup([
      { id: "7", name: "Alex Kim", email: "office@pm.example", phone: null, address: "1 A St" },
      { id: "8", name: "Jordan Kim", email: "office@pm.example", phone: null, address: "2 B St" },
    ]);
    const id = await arrive(db, ai("Repair", "Non-urgent"), "Leak at the unit.", { name: "Jordan Kim", email: "office@pm.example" });
    await runDeliveries(db, c);
    expect(crm.notes.size).toBe(0);
    expect(await delivery(db, id, "crm")).toMatchObject({ status: "held", hold_reason: "crm_unclear" });
    expect(await reviewQueue(db)).toMatchObject([{ id, review: ["crm_unclear"] }]);

    await pickCrmContact(db, id, "8");
    await runDeliveries(db, c);
    expect([...crm.notes.values()].map((n) => n.contactId)).toEqual(["8"]);
    expect(await reviewQueue(db)).toEqual([]);
    await expect(pickCrmContact(db, id, "999")).rejects.toThrow();
  });

  it("leaves one note however often the message is retried, and a correction updates it (Req4-R5, Req7-R5)", async () => {
    process.env.SHADOW_MODE = "off";
    const db = await testDb();
    const { crm, c } = setup();
    const maya = await invite(db, "maya@quillmoor.test", "manager", "Maya");
    crm.down = true;
    const id = await arrive(db, ai("Repair", "Non-urgent"), "Tap drips.");
    for (let i = 0; i < 3; i++) {
      await runDeliveries(db, c);
      await db.query(`update deliveries set run_after = now() where message_id = $1`, [id]);
    }
    expect(crm.notes.size).toBe(0);
    crm.down = false;
    await runDeliveries(db, c);
    await db.query(`update deliveries set status = 'queued' where message_id = $1`, [id]);
    await runDeliveries(db, c);
    expect(crm.notes.size).toBe(1);

    await decide(db, { messageId: id, staffId: maya.id, action: "correct", type: "Complaint", urgency: "Non-urgent", note: null });
    await runDeliveries(db, c);
    const notes = [...crm.notes.values()];
    expect(notes).toHaveLength(1);
    expect(notes[0].body).toContain("myTriage: Complaint, Non-urgent");
    expect(notes[0].body).toContain("Corrected by Maya from Repair · Non-urgent.");
    expect(notes[0].body).not.toContain("Reason:");
  });

  it("in shadow mode, writes to the CRM only after the review decision (Req6-R4)", async () => {
    process.env.SHADOW_MODE = "on";
    const db = await testDb();
    const { crm, c } = setup();
    const maya = await invite(db, "maya@quillmoor.test", "manager", "Maya");
    const id = await arrive(db, ai("Quote", "Non-urgent"), "Quote for a heat pump.");
    await runDeliveries(db, c);
    expect(crm.calls).toBe(0);
    await decide(db, { messageId: id, staffId: maya.id, action: "approve", type: null, urgency: "Non-urgent", note: null });
    await runDeliveries(db, c);
    expect([...crm.notes.values()][0].body).toContain("Approved by Maya");
  });

  it("writes nothing for an unclear app-side customer match (Req4-R4)", async () => {
    process.env.SHADOW_MODE = "off";
    const db = await testDb();
    const { crm, c } = setup();
    for (let i = 0; i < 2; i++) {
      const [cust] = await db.query<{ id: string }>("insert into customers (name) values ('x') returning id");
      await db.query("insert into customer_identities (customer_id, kind, value) values ($1, 'email', 'shared@example.com')", [cust.id]);
    }
    const maya = await invite(db, "maya@quillmoor.test", "manager", "Maya");
    const id = await arrive(db, ai("Repair", "Non-urgent"), "Leak.", { email: "shared@example.com" });
    await decide(db, { messageId: id, staffId: maya.id, action: "approve", type: null, urgency: "Non-urgent", note: null });
    await runDeliveries(db, c);
    expect(crm.calls).toBe(0);
    expect((await delivery(db, id, "crm")).status).toBe("skipped");
  });

  it("compares fields loosely: formatting and a shorter name aren't conflicts", () => {
    const crm = { id: "1", name: "Dana Smith", email: "Dana@Example.com", phone: "(555) 010-0100", address: "5 Elm St., Milton" };
    expect(compareFields(crm, { name: "dana", email: "dana@example.com", phone: "+1 555-010-0100", address: "5 elm st, milton" }))
      .toEqual({ fill: {}, conflicts: [] });
    expect(compareFields(crm, { name: "Chris Jones" }).conflicts).toHaveLength(1);
  });
});
