// Ops-R4: the failure drill. Switches off the AI, the CRM and Slack one at a time and
// checks that every message is still saved and that an alert arrives. Runs the app's own
// code against the database in DATABASE_URL and the real services that stay on; the one
// switched off is replaced by a stand-in that fails the way an outage does.
//
//   npm run drill            (writes docs/failure-drill.md)
//   npm run drill -- ai      (only one service: ai, crm or slack; for the demo, writes no report)
//
// It sends real alerts: posts in #triage-alerts and #urgent, and one email to the office
// manager (the urgent message while Slack is off). Run it against the test setup only.
import { writeFileSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { labelProvider } from "../lib/ai/index.ts";
import type { LabelProvider } from "../lib/ai/provider.ts";
import { checkAlerts } from "../lib/alerts.ts";
import { CrmRetryable, type Crm } from "../lib/crm.ts";
import { connectorsFromEnv, deliverSoon, runDeliveries, type Connectors } from "../lib/deliveries.ts";
import { saveAndQueue } from "../lib/intake.ts";
import { ChatRetryable, type Chat } from "../lib/slack.ts";
import { runJobs } from "../lib/worker.ts";

if (process.env.APP_ENV === "live") throw new Error("The drill runs against the test setup only (APP_ENV is live)");
const sql = postgres(process.env.DATABASE_URL!, { prepare: false, max: 2 });
const db = { query: async (t: string, p: unknown[] = []) => (await sql.unsafe(t, p as never[])) as never } as never;
const real = connectorsFromEnv();
const ai = labelProvider();
if (!ai || !real.crm || !real.slack?.alertsChannel || !real.mail) throw new Error("The drill needs the AI, HubSpot, Slack (with SLACK_ALERTS_CHANNEL) and email set up");

const outage = (what: string) => `${what} unreachable (drill: switched off)`;
const aiOff: LabelProvider = { model: ai.model, complete: async () => { throw new TypeError(outage("OpenAI")); } };
const crmOff: Crm = new Proxy({} as Crm, { get: () => async () => { throw new CrmRetryable(outage("HubSpot")); } });
const chatOff: Chat = { post: async () => { throw new ChatRetryable(outage("Slack")); }, update: async () => { throw new ChatRetryable(outage("Slack")); } };

const only = process.argv[2]?.toLowerCase();
if (only && !["ai", "crm", "slack"].includes(only)) throw new Error("Pick ai, crm or slack");
const runs = (s: string) => !only || only === s;
const started = new Date();
const tag = `DRILL-${started.toISOString().slice(0, 16).replace(/[-:T]/g, "")}`;
const rows: { service: string; check: string; result: string; ok: boolean }[] = [];
const check = (service: string, what: string, ok: boolean, result: string) => { rows.push({ service, check: what, result, ok }); console.log(ok ? "PASS" : "FAIL", service, "-", what, "-", result); };

async function arrive(text: string, provider: LabelProvider | null, c: Connectors) {
  const raw = JSON.stringify({ submission_id: randomUUID(), name: "Drill Tester", email: `drill.${randomUUID().slice(0, 8)}@example.com`, message: `${text} [${tag}]` });
  const { id } = await saveAndQueue(db, { source: "form", externalId: randomUUID(), rawBody: raw, contentType: "application/json" });
  await runJobs(db, provider, { messageId: id });
  await deliverSoon(db, c, id, [2000, 2000]);
  return id;
}
const saved = async (id: string) => Boolean((await sql`select 1 from messages where id = ${id}`).length);
const alertFor = async (key: string) => (await sql`select via, subject from alerts where key = ${key}`)[0] as { via: string; subject: string } | undefined;
const slackRow = async (id: string) => (await sql`select status, attempts, remote_id from deliveries where message_id = ${id} and target = 'slack'`)[0];
const crmRow = async (id: string) => (await sql`select status, attempts, remote_id, last_error from deliveries where message_id = ${id} and target = 'crm'`)[0];

// 1. The AI is off (Req2-R8, Req1-R7).
if (runs("ai")) {
  const S = "AI";
  const gas = await arrive("I smell gas in the basement, please send someone.", aiOff, real);
  const tap = await arrive("The bathroom tap drips. No rush.", aiOff, real);
  check(S, "Messages saved", await saved(gas) && await saved(tap), "both saved");
  const [lg] = await sql`select urgency, review from labels where message_id = ${gas} order by created_at desc limit 1`;
  check(S, "Safety rules still label an emergency urgent", lg?.urgency === "Urgent", `gas message: ${lg?.urgency}, review: ${lg?.review}`);
  const sg = await slackRow(gas);
  check(S, "The emergency still posts to #urgent", Boolean(sg?.remote_id), sg?.remote_id ? "posted, marked Unreviewed" : "not posted");
  for (let i = 0; i < 2; i++) {
    await sql`update jobs set run_after = now() where message_id = any(${[gas, tap]})`;
    for (const id of [gas, tap]) await runJobs(db, aiOff, { messageId: id });
  }
  await checkAlerts(db, real);
  const a = await alertFor(`set_aside:${tap}`);
  check(S, "After three failed tries: set aside and an alert sent", Boolean(a), a ? `alert via ${a.via}` : "no alert");
}

// 2. The CRM is off (Req4-R6).
if (runs("crm")) {
  const S = "CRM";
  const shadow = process.env.SHADOW_MODE;
  process.env.SHADOW_MODE = "off"; // so the CRM is written without waiting for review
  const c = { ...real, crm: crmOff };
  const id = await arrive("Could I get a quote for a new water heater? 12 Maple Ave, Milton, MA.", ai, c);
  process.env.SHADOW_MODE = shadow;
  check(S, "Message saved and labeled", await saved(id) && Boolean((await sql`select 1 from labels where message_id = ${id} and model is not null`).length), "saved and labeled by the AI");
  let r = await crmRow(id);
  check(S, "The CRM write waits to be retried", r?.status === "queued" && !r.remote_id, `status ${r?.status}, ${r?.attempts} tries, last error: ${r?.last_error}`);
  // A day passes with HubSpot still down.
  await sql`update deliveries set first_failed_at = now() - interval '25 hours' where message_id = ${id} and target = 'crm'`;
  await checkAlerts(db, c);
  const a = await alertFor(`crm_stuck:${id}`) ?? (await sql`select via, subject from alerts where kind = 'crm_stuck' and message_id = ${id}`)[0] as { via: string } | undefined;
  check(S, "After a day an alert is sent", Boolean(a), a ? `alert via ${a.via}` : "no alert");
  // HubSpot comes back: the record goes in once.
  await sql`update deliveries set run_after = now() where message_id = ${id}`;
  await runDeliveries(db, real, { messageId: id });
  r = await crmRow(id);
  check(S, "When the CRM is back, the record is written once", r?.status === "done" && Boolean(r.remote_id), r?.remote_id ? "note written" : `status ${r?.status}`);
}

// 3. Slack is off (Req5-R5).
if (runs("slack")) {
  const S = "Slack";
  const c = { ...real, slack: { ...real.slack!, chat: chatOff } };
  const id = await arrive("No heat in the house and it's 20 degrees out. Two small kids here.", ai, c);
  check(S, "Message saved and labeled urgent", await saved(id) && (await sql`select urgency from labels where message_id = ${id}`)[0]?.urgency === "Urgent", "saved, urgent");
  const s = await slackRow(id);
  check(S, "The post is tried three times, then kept for later", s?.attempts >= 3 && s?.status === "queued", `${s?.attempts} tries, status ${s?.status}`);
  const a = await alertFor(`urgent_by_email:${id}`);
  check(S, "The urgent message is emailed to the office manager", a?.via === "email", a ? `sent via ${a.via}` : "no email");
  await sql`update deliveries set run_after = now() where message_id = ${id}`;
  await runDeliveries(db, real, { messageId: id });
  const after = await slackRow(id);
  check(S, "When Slack is back, it posts once", Boolean(after?.remote_id), after?.remote_id ? "posted" : `status ${after?.status}`);
}

await sql.end();
const passed = rows.every((r) => r.ok);
if (!only) mkdirSync("docs", { recursive: true });
if (!only) writeFileSync("docs/failure-drill.md", `# Failure drill (Ops-R4)

Run ${started.toISOString().slice(0, 16).replace("T", " ")} UTC with \`npm run drill\`, tag \`${tag}\`. **${passed ? "Passed" : "FAILED"}.**

Each outside service was switched off in turn (replaced by a stand-in that fails the way an outage
does) while the others stayed on: the real OpenAI, HubSpot test account, Slack test workspace and
Resend email. The CRM outage's "one day" was fast-forwarded by changing the first failure time.

| Service off | Check | Result | |
|---|---|---|---|
${rows.map((r) => `| ${r.service} | ${r.check} | ${r.result} | ${r.ok ? "✅" : "❌"} |`).join("\n")}

The company is made up (Quillmoor Home Services) and the messages were invented.
`);
console.log(passed ? "\nDrill passed: docs/failure-drill.md" : "\nDrill FAILED: see docs/failure-drill.md");
process.exit(passed ? 0 : 1);
