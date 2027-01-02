// System alerts (milestone 4). Decision 2026-12-28: #triage-alerts gets system alerts only;
// when Slack is down, alerts go by email. Each alert is sent once, keyed by what it is about.
import type { Db } from "./db-types.ts";
import type { Connectors } from "./deliveries.ts";
import { hidePhones, townOf } from "./slack.ts";

export type AlertKind = "set_aside" | "crm_stuck" | "urgent_by_email" | "flood" | "selftest" | "selftest_ok";

/** Who gets alert emails: ALERT_EMAIL (comma-separated) if set, otherwise every active manager. */
async function recipients(db: Db): Promise<string[]> {
  const set = (process.env.ALERT_EMAIL ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (set.length) return set;
  return (await db.query<{ email: string }>(`select email from staff where role = 'manager' and active`)).map((r) => r.email);
}

interface Alert { key: string; kind: AlertKind; messageId: string | null; subject: string; body: string; slack: boolean }

/**
 * Sends one alert: to #triage-alerts if `slack` and Slack works, otherwise by email.
 * Returns false if it couldn't be sent (it will be tried again on the next run).
 */
export async function sendAlert(db: Db, c: Connectors, a: Alert): Promise<boolean> {
  const claimed = await db.query<{ id: string }>(
    `insert into alerts (key, kind, message_id, subject, body) values ($1, $2, $3, $4, $5)
     on conflict (key) do nothing returning id::text`,
    [a.key, a.kind, a.messageId, a.subject, a.body]);
  if (!claimed.length) return true; // already sent, or being sent by another run
  const id = claimed[0].id;
  const errors: string[] = [];

  if (a.slack && c.slack?.alertsChannel) {
    try {
      await c.slack.chat.post(c.slack.alertsChannel, `*${a.subject}*\n${a.body}`);
      await db.query(`update alerts set via = 'slack' where id = $1`, [id]);
      return true;
    } catch (e) {
      errors.push(`Slack: ${e instanceof Error ? e.message : e}`);
    }
  }
  const to = await recipients(db);
  if (c.mail && to.length) {
    try {
      await c.mail(to, a.subject, a.body, `alert/${a.key}`.slice(0, 256));
      await db.query(`update alerts set via = 'email', error = $2 where id = $1`, [id, errors.join("; ") || null]);
      return true;
    } catch (e) {
      errors.push(`Email: ${e instanceof Error ? e.message : e}`);
    }
  } else {
    errors.push(c.mail ? "No one to email (no active manager, ALERT_EMAIL empty)" : "Email is not set up");
  }
  console.error(`alert ${a.key} not sent:`, errors.join("; "));
  await db.query(`delete from alerts where id = $1`, [id]);
  return false;
}

/** After this many failed posts, an urgent message is emailed as well (Req5-R5). */
export const SLACK_TRIES_BEFORE_EMAIL = 3;
/** A CRM write still failing after this long sends an alert (Req4-R6). */
const CRM_STUCK_AFTER = "24 hours";

/**
 * Looks for anything that needs an alert and sends it, once each:
 * - a message set aside after three failed tries (Req1-R7)
 * - an urgent post Slack keeps refusing: emailed to the office manager (Req5-R5)
 * - a CRM write still failing after a day (Req4-R6)
 */
export async function checkAlerts(db: Db, c: Connectors): Promise<number> {
  let sent = 0;
  const link = (id: string) => `${c.appUrl}/messages/${id}`;

  const setAside = await db.query<{ message_id: string; last_error: string | null }>(
    `select j.message_id, j.last_error from jobs j
      where j.status = 'set_aside' and not exists (select 1 from alerts a where a.key = 'set_aside:' || j.message_id)
        -- a set-aside self-test has its own alert (Ops-R3)
        and not exists (select 1 from messages m where m.id = j.message_id and m.source = 'selftest')
      order by j.run_after limit 20`);
  for (const r of setAside) {
    if (await sendAlert(db, c, {
      key: `set_aside:${r.message_id}`, kind: "set_aside", messageId: r.message_id, slack: true,
      subject: "A message was set aside after three failed tries",
      body: `It is waiting in the review queue. Last error: ${r.last_error ?? "unknown"}\n${link(r.message_id)}`,
    })) sent++;
  }

  const slackDown = await db.query<{ message_id: string; last_error: string | null; type: string | null; reason: string; contact_name: string | null; contact_address: string | null }>(
    `select d.message_id, d.last_error, l.type, l.reason, l.contact_name, l.contact_address
       from deliveries d
       join lateral (select * from labels where message_id = d.message_id order by created_at desc, id desc limit 1) l on true
      where d.target = 'slack' and d.status = 'queued' and d.remote_id is null and d.attempts >= $1
        and not exists (select 1 from alerts a where a.key = 'urgent_by_email:' || d.message_id)
      limit 20`, [SLACK_TRIES_BEFORE_EMAIL]);
  for (const r of slackDown) {
    const who = [r.contact_name ?? "Unknown customer", townOf(r.contact_address)].filter(Boolean).join(", ");
    if (await sendAlert(db, c, {
      key: `urgent_by_email:${r.message_id}`, kind: "urgent_by_email", messageId: r.message_id, slack: false,
      subject: `URGENT: ${r.type ?? "Unlabeled"} · ${who}`,
      body: [
        "This urgent message could not be posted to #urgent, so it is emailed instead.",
        "", `${r.type ?? "Unlabeled"} · ${who}`, hidePhones(r.reason), "", `Open the message: ${link(r.message_id)}`,
        "", `Slack error: ${r.last_error ?? "unknown"}. The app keeps trying to post it.`,
      ].join("\n"),
    })) sent++;
  }

  const crmStuck = await db.query<{ message_id: string; last_error: string | null; first_failed_at: Date }>(
    `select d.message_id, d.last_error, d.first_failed_at from deliveries d
      where d.target = 'crm' and d.status in ('queued', 'running') and d.first_failed_at < now() - interval '${CRM_STUCK_AFTER}'
        and not exists (select 1 from alerts a where a.key = 'crm_stuck:' || d.message_id)
      limit 20`);
  for (const r of crmStuck) {
    if (await sendAlert(db, c, {
      key: `crm_stuck:${r.message_id}`, kind: "crm_stuck", messageId: r.message_id, slack: true,
      subject: "The CRM has refused a record for over a day",
      body: `First failed ${new Date(r.first_failed_at).toISOString().slice(0, 16).replace("T", " ")} UTC. The app keeps retrying. Last error: ${r.last_error ?? "unknown"}\n${link(r.message_id)}`,
    })) sent++;
  }
  // Req1-R8: one alert per flooding customer per hour.
  const floods = await db.query<{ customer_id: string; hour: string; n: number; message_id: string }>(
    `select m.customer_id, to_char(date_trunc('hour', l.created_at), 'YYYY-MM-DD"T"HH24') as hour, count(*)::int as n,
            (array_agg(m.id order by m.received_at desc))[1] as message_id
       from labels l join messages m on m.id = l.message_id
      where 'flood' = any(l.review) and l.created_at > now() - interval '2 hours' and m.customer_id is not null
      group by 1, 2`);
  for (const r of floods) {
    const key = `flood:${r.customer_id}:${r.hour}`;
    const [done] = await db.query(`select 1 from alerts where key = $1`, [key]);
    if (done) continue;
    if (await sendAlert(db, c, {
      key, kind: "flood", messageId: r.message_id, slack: true,
      subject: "One sender went past the hourly message limit",
      body: `Messages past the limit of ${process.env.FLOOD_LIMIT_PER_HOUR || 10} an hour are held for review without the AI. Latest: ${link(r.message_id)}`,
    })) sent++;
  }
  return sent;
}
