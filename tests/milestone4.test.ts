import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LabelProvider } from "@/lib/ai/provider";
import { checkAlerts, sendAlert } from "@/lib/alerts";
import { invite } from "@/lib/auth";
import { deliverSoon, runDeliveries, type Connectors } from "@/lib/deliveries";
import { saveAndQueue } from "@/lib/intake";
import { closeEarlier, decide, decisionLog, earlierWaiting, reviewQueue } from "@/lib/review";
import type { Chat } from "@/lib/slack";
import { runJobs } from "@/lib/worker";
import { checkSelfTest, clearOldSelfTests, selfTestBody, selfTestDue, selfTestEnabled, sendSelfTest } from "@/lib/selftest";
import { recentMessages } from "@/lib/intake";
import { testDb } from "./helpers";

type TestDb = Awaited<ReturnType<typeof testDb>>;

function fakeChat() {
  const posts: { channel: string; text: string }[] = [];
  const state = { posts, down: false };
  const chat: Chat = {
    async post(channel, text) {
      if (state.down) throw new Error("Slack service_unavailable");
      posts.push({ channel, text });
      return { channel: channel === "#urgent" ? "C0URGENT" : "C0ALERTS", ts: `${posts.length}.000` };
    },
    async update() {},
  };
  return { chat, state };
}

function setup() {
  const slack = fakeChat();
  const emails: { to: string[]; subject: string; text: string; key: string }[] = [];
  const mail = { down: false };
  const c: Connectors = {
    crm: null,
    slack: { chat: slack.chat, urgentChannel: "#urgent", alertsChannel: "#triage-alerts" },
    mail: async (to, subject, text, key) => { if (mail.down) throw new Error("Resend 500"); emails.push({ to, subject, text, key }); },
    appUrl: "https://triage.test",
  };
  return { c, slack: slack.state, emails, mail };
}

let calls = 0;
const ai = (type = "Repair", urgency = "Non-urgent"): LabelProvider => ({
  model: "fake",
  complete: async () => { calls++; return { type, urgency, reason: "Because. Call 555-010-0177.", name: null, phone: null, address: null, problem: "Something" }; },
});
const down: LabelProvider = { model: "fake", complete: async () => { calls++; throw new Error("OpenAI 503"); } };

async function arrive(db: TestDb, provider: LabelProvider | null, text: string, email = `${randomUUID()}@example.com`) {
  const raw = JSON.stringify({ submission_id: randomUUID(), name: "Pat Lee", email, message: text });
  const { id } = await saveAndQueue(db, { source: "form", externalId: randomUUID(), rawBody: raw, contentType: "application/json" });
  await runJobs(db, provider, { messageId: id });
  return id;
}

let before: Record<string, string | undefined>;
beforeEach(() => { before = { SHADOW_MODE: process.env.SHADOW_MODE, FLOOD: process.env.FLOOD_LIMIT_PER_HOUR, ALERT: process.env.ALERT_EMAIL }; calls = 0; });
afterEach(() => {
  process.env.SHADOW_MODE = before.SHADOW_MODE;
  if (before.FLOOD === undefined) delete process.env.FLOOD_LIMIT_PER_HOUR; else process.env.FLOOD_LIMIT_PER_HOUR = before.FLOOD;
  if (before.ALERT === undefined) delete process.env.ALERT_EMAIL; else process.env.ALERT_EMAIL = before.ALERT;
});

describe("set aside, then alert (Req1-R7)", () => {
  it("after three failed tries the message is set aside and #triage-alerts hears about it once", async () => {
    process.env.SHADOW_MODE = "on";
    const db = await testDb();
    const { c, slack } = setup();
    const id = await arrive(db, down, "The kitchen tap drips.");
    for (let i = 0; i < 2; i++) {
      await db.query("update jobs set run_after = now()");
      await runJobs(db, down, { messageId: id });
    }
    expect((await db.query<{ status: string }>("select status from jobs where message_id = $1", [id]))[0].status).toBe("set_aside");
    await checkAlerts(db, c);
    await checkAlerts(db, c);
    const alerts = slack.posts.filter((p) => p.channel === "#triage-alerts");
    expect(alerts).toHaveLength(1);
    expect(alerts[0].text).toContain("set aside after three failed tries");
    expect(alerts[0].text).toContain(`https://triage.test/messages/${id}`);
    expect(await reviewQueue(db)).toMatchObject([{ id }]);
  });

  it("emails the alert when Slack is down, and tries again later if nothing worked", async () => {
    const db = await testDb();
    const { c, slack, emails, mail } = setup();
    await invite(db, "maya@quillmoor.test", "manager", "Maya");
    await invite(db, "vic@quillmoor.test", "viewer", "Vic");
    slack.down = true;
    mail.down = true;
    const a = { key: "set_aside:test", kind: "set_aside" as const, messageId: null, subject: "S", body: "B", slack: true };
    expect(await sendAlert(db, c, a)).toBe(false);
    expect(await db.query("select 1 from alerts")).toHaveLength(0);
    mail.down = false;
    expect(await sendAlert(db, c, a)).toBe(true);
    expect(emails).toEqual([{ to: ["maya@quillmoor.test"], subject: "S", text: "B", key: "alert/set_aside:test" }]);
    expect((await db.query<{ via: string; error: string }>("select via, error from alerts"))[0]).toMatchObject({ via: "email", error: "Slack: Slack service_unavailable" });
    await sendAlert(db, c, a);
    expect(emails).toHaveLength(1);
  });

  it("sends alert emails to ALERT_EMAIL when it is set", async () => {
    process.env.ALERT_EMAIL = "ops@quillmoor.test, owner@quillmoor.test";
    const db = await testDb();
    const { c, emails } = setup();
    c.slack = null;
    await sendAlert(db, c, { key: "k", kind: "flood", messageId: null, subject: "S", body: "B", slack: true });
    expect(emails[0].to).toEqual(["ops@quillmoor.test", "owner@quillmoor.test"]);
  });
});

describe("email the alert when Slack fails (Req5-R5)", () => {
  it("retries the #urgent post twice, then emails the office manager once, and still posts when Slack is back", async () => {
    process.env.SHADOW_MODE = "on";
    const db = await testDb();
    const { c, slack, emails } = setup();
    await invite(db, "maya@quillmoor.test", "manager", "Maya");
    slack.down = true;
    const id = await arrive(db, ai("Repair", "Urgent"), "Strong gas smell in the basement!");
    await deliverSoon(db, c, id, [0, 0]);
    const [d] = await db.query<{ attempts: number; status: string }>("select attempts, status from deliveries where message_id = $1 and target = 'slack'", [id]);
    expect(d).toMatchObject({ attempts: 3, status: "queued" });
    expect(emails).toHaveLength(1);
    expect(emails[0].subject).toBe("URGENT: Repair · Pat Lee");
    expect(emails[0].text).toContain(`https://triage.test/messages/${id}`);
    expect(emails[0].text).not.toContain("555-010-0177");

    await checkAlerts(db, c);
    expect(emails).toHaveLength(1);
    slack.down = false;
    await db.query("update deliveries set run_after = now()");
    await runDeliveries(db, c);
    expect(slack.posts.filter((p) => p.channel === "#urgent")).toHaveLength(1);
  });

  it("doesn't email when the post works on a quick retry", async () => {
    process.env.SHADOW_MODE = "on";
    const db = await testDb();
    const { c, slack, emails } = setup();
    await invite(db, "maya@quillmoor.test", "manager", "Maya");
    slack.down = true;
    const id = await arrive(db, ai("Repair", "Urgent"), "Water is flooding the basement.");
    await runDeliveries(db, c, { messageId: id });
    slack.down = false;
    await deliverSoon(db, c, id, [0, 0]);
    expect(slack.posts.filter((p) => p.channel === "#urgent")).toHaveLength(1);
    expect(emails).toHaveLength(0);
  });
});

describe("CRM outage (Req4-R6)", () => {
  it("alerts once when a CRM write is still failing after a day", async () => {
    const db = await testDb();
    const { c, slack } = setup();
    const id = await arrive(db, ai(), "Quote for a heat pump.");
    await db.query(
      `insert into deliveries (message_id, target, status, attempts, last_error, first_failed_at)
       values ($1, 'crm', 'queued', 30, 'HubSpot 503', now() - interval '23 hours')`, [id]);
    await checkAlerts(db, c);
    expect(slack.posts).toHaveLength(0);
    await db.query("update deliveries set first_failed_at = now() - interval '25 hours'");
    await checkAlerts(db, c);
    await checkAlerts(db, c);
    expect(slack.posts).toHaveLength(1);
    expect(slack.posts[0].text).toContain("refused a record for over a day");
    expect(slack.posts[0].text).toContain("HubSpot 503");
  });
});

describe("flood limit (Req1-R8)", () => {
  it("past the hourly limit, holds a sender's messages for review without calling the AI, and alerts once", async () => {
    process.env.SHADOW_MODE = "off";
    process.env.FLOOD_LIMIT_PER_HOUR = "3";
    const db = await testDb();
    const { c, slack } = setup();
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push(await arrive(db, ai(), `Buy cheap SEO services now #${i}`, "spammer@example.com"));
    expect(calls).toBe(3);
    const review = await db.query<{ review: string[]; needs_review: boolean; model: string | null }>(
      "select l.review, l.needs_review, l.model from labels l join messages m on m.id = l.message_id order by m.received_at");
    expect(review.slice(0, 3).every((r) => !r.review.includes("flood"))).toBe(true);
    expect(review.slice(3)).toEqual([
      { review: ["flood"], needs_review: true, model: null },
      { review: ["flood"], needs_review: true, model: null },
    ]);
    expect((await reviewQueue(db)).filter((q) => q.review.includes("flood")).map((q) => q.id).sort()).toEqual(ids.slice(3).sort());
    await checkAlerts(db, c);
    await checkAlerts(db, c);
    expect(slack.posts.filter((p) => p.channel === "#triage-alerts")).toHaveLength(1);
  });

  it("still marks an emergency in a flood urgent, by the safety rules", async () => {
    process.env.SHADOW_MODE = "off";
    process.env.FLOOD_LIMIT_PER_HOUR = "1";
    const db = await testDb();
    await arrive(db, ai(), "Hello", "busy@example.com");
    const id = await arrive(db, ai(), "Now I smell gas in the kitchen!", "busy@example.com");
    const [l] = await db.query<{ urgency: string; review: string[] }>("select urgency, review from labels where message_id = $1", [id]);
    expect(l).toEqual({ urgency: "Urgent", review: ["flood"] });
  });

  it("counts only the last hour", async () => {
    process.env.SHADOW_MODE = "off";
    process.env.FLOOD_LIMIT_PER_HOUR = "1";
    const db = await testDb();
    const first = await arrive(db, ai(), "Hello", "steady@example.com");
    await db.query("update messages set received_at = now() - interval '61 minutes' where id = $1", [first]);
    await arrive(db, ai(), "Hello again", "steady@example.com");
    expect(calls).toBe(2);
  });
});

describe("keep labeling when the AI is down (Req2-R8)", () => {
  it("with the AI switched off, the safety rules label every message, all go to review, and a gas leak still posts", async () => {
    process.env.SHADOW_MODE = "off";
    const db = await testDb();
    const { c, slack } = setup();
    const gas = await arrive(db, null, "I smell gas near the stove.");
    const tap = await arrive(db, null, "The tap drips.");
    const labels = await db.query<{ message_id: string; type: string | null; urgency: string; review: string[] }>(
      "select message_id, type, urgency, review from labels");
    expect(labels.find((l) => l.message_id === gas)).toMatchObject({ type: null, urgency: "Urgent", review: ["ai_unavailable"] });
    expect(labels.find((l) => l.message_id === tap)).toMatchObject({ type: null, urgency: "Non-urgent", review: ["ai_unavailable"] });
    expect((await db.query<{ status: string }>("select status from jobs")).every((j) => j.status === "done")).toBe(true);
    expect((await reviewQueue(db)).map((q) => q.id).sort()).toEqual([gas, tap].sort());
    await runDeliveries(db, c);
    expect(slack.posts.filter((p) => p.channel === "#urgent")).toHaveLength(1);
    expect(slack.posts[0].text).toContain("*Unreviewed*");
  });
});

describe("closing a customer's earlier messages with a later one (decision 2027-01-01)", () => {
  it("offers the earlier waiting messages, safety-rule ones flagged, and closes the ticked ones with their own labels", async () => {
    process.env.SHADOW_MODE = "on";
    const db = await testDb();
    const maya = await invite(db, "maya@quillmoor.test", "manager", "Maya");
    const email = "priya@example.com";
    const first = await arrive(db, ai("Repair", "Non-urgent"), "The AC isn't cooling.", email);
    const gas = await arrive(db, ai("Repair", "Urgent"), "Also I smell gas by the furnace.", email);
    const unlabeled = await arrive(db, null, "Hello?", email);
    const other = await arrive(db, ai(), "Someone else's tap drips.");
    const later = await arrive(db, ai("Complaint", "Urgent"), "The AC still isn't cooling after your visit.", email);

    const offered = await earlierWaiting(db, later);
    expect(offered.map((e) => [e.id, e.type, e.safety])).toEqual([[first, "Repair", false], [gas, "Repair", true]]);
    expect(await earlierWaiting(db, first)).toEqual([]);

    await decide(db, { messageId: later, staffId: maya.id, action: "correct", type: "Repair", urgency: "Urgent", note: null });
    // Only offered ids are closed: not the unlabeled one, nor another customer's.
    expect(await closeEarlier(db, { messageId: later, ids: [first, unlabeled, other], staffId: maya.id })).toEqual([first]);

    const log = await decisionLog(db);
    const closed = log.find((e) => e.message_id === first)!;
    expect(closed).toMatchObject({ action: "approve", type: "Repair", urgency: "Non-urgent", note: `Closed with message #${later.slice(0, 8)}` });
    const waiting = (await reviewQueue(db)).map((q) => q.id);
    expect(waiting).toContain(gas);
    expect(waiting).toContain(unlabeled);
    expect(waiting).not.toContain(first);
    expect(waiting).not.toContain(later);
    // Closing twice does nothing more.
    expect(await closeEarlier(db, { messageId: later, ids: [first], staffId: maya.id })).toEqual([]);
  });
});

describe("hourly self-test (Ops-R3)", () => {
  const selfTest = async (db: TestDb, provider: LabelProvider | null) => {
    const { id } = await saveAndQueue(db, { source: "selftest", externalId: randomUUID(), rawBody: selfTestBody(), contentType: "application/json" });
    await runJobs(db, provider, { messageId: id });
    return id;
  };

  it("is labeled like any message but stays out of the queue, the message list, customers, Slack and the CRM", async () => {
    process.env.SHADOW_MODE = "on";
    const db = await testDb();
    expect(await selfTestDue(db)).toBe(true);
    const id = await selfTest(db, ai("Repair", "Urgent"));
    expect(await selfTestDue(db)).toBe(false);
    const [l] = await db.query<{ model: string; needs_review: boolean }>("select model, needs_review from labels where message_id = $1", [id]);
    expect(l).toEqual({ model: "fake", needs_review: false });
    expect(await db.query("select 1 from deliveries")).toHaveLength(0);
    expect(await db.query("select 1 from customers")).toHaveLength(0);
    expect(await reviewQueue(db)).toEqual([]);
    expect(await recentMessages(db)).toEqual([]);
  });

  it("alerts once when a self-test isn't labeled by the AI within 10 minutes, and once when it passes again", async () => {
    const db = await testDb();
    const { c, slack } = setup();
    const failed = await selfTest(db, down);
    await checkSelfTest(db, c);
    expect(slack.posts).toHaveLength(0);
    await db.query("update messages set received_at = now() - interval '11 minutes' where id = $1", [failed]);
    await checkSelfTest(db, c);
    await checkSelfTest(db, c);
    expect(slack.posts).toHaveLength(1);
    expect(slack.posts[0].channel).toBe("#triage-alerts");
    expect(slack.posts[0].text).toContain("Self-test failed");
    expect(slack.posts[0].text).toContain("OpenAI 503");

    // A set-aside self-test doesn't also get the set-aside alert.
    for (let i = 0; i < 2; i++) { await db.query("update jobs set run_after = now()"); await runJobs(db, down, { messageId: failed }); }
    await checkAlerts(db, c);
    expect(slack.posts).toHaveLength(1);

    await selfTest(db, ai());
    await checkSelfTest(db, c);
    await checkSelfTest(db, c);
    expect(slack.posts).toHaveLength(2);
    expect(slack.posts[1].text).toContain("Self-test passing again");
  });

  it("sends the test through the app's own form intake with the scheduler's secret", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response("{}", { status: 202 }); }) as unknown as typeof fetch;
    await sendSelfTest("https://triage.test", "s3cret", fetcher);
    expect(calls[0].url).toBe("https://triage.test/api/intake/form");
    expect(calls[0].init.headers).toMatchObject({ authorization: "Bearer s3cret", "x-self-test": "1" });
    const failing = (async () => new Response("{}", { status: 500 })) as unknown as typeof fetch;
    await expect(sendSelfTest("https://triage.test", "s3cret", failing)).rejects.toThrow("500");
  });

  it("is off unless SELF_TEST=on, and old self-tests are cleared either way", async () => {
    const before = process.env.SELF_TEST;
    try {
      delete process.env.SELF_TEST;
      expect(selfTestEnabled()).toBe(false);
      process.env.SELF_TEST = "off";
      expect(selfTestEnabled()).toBe(false);
      process.env.SELF_TEST = "on";
      expect(selfTestEnabled()).toBe(true);
    } finally {
      if (before === undefined) delete process.env.SELF_TEST; else process.env.SELF_TEST = before;
    }
    const db = await testDb();
    const old = await selfTest(db, ai());
    const recent = await selfTest(db, ai());
    await db.query("update messages set received_at = now() - interval '8 days' where id = $1", [old]);
    await clearOldSelfTests(db);
    const left = (await db.query<{ id: string }>("select id from messages")).map((r) => r.id);
    expect(left).toEqual([recent]);
  });
});
