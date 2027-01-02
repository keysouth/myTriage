// Ops-R3: every hour the app sends itself a test message through its own form intake.
// If it isn't labeled by the AI within 10 minutes, #triage-alerts hears about it (or the
// office manager, by email, if Slack is down), so a broken connection isn't mistaken
// for a quiet night. The scheduler that calls /api/jobs/run drives it.
// Off by default: set SELF_TEST=on to turn it on.
import { randomUUID } from "node:crypto";
import { sendAlert } from "./alerts.ts";
import type { Db } from "./db-types.ts";
import type { Connectors } from "./deliveries.ts";

/** A new self-test goes out when the last one is older than this. */
export const SELF_TEST_EVERY = "55 minutes";
/** A self-test not labeled by the AI in this long sends an alert. */
export const LABEL_WITHIN = "10 minutes";
/** Old self-tests are deleted after this long. */
const KEEP_FOR = "7 days";

export const SELF_TEST_HEADER = "x-self-test";

/** The feature flag: the self-test runs only with SELF_TEST=on. */
export const selfTestEnabled = () => process.env.SELF_TEST === "on";

/** Builds the self-test form submission: a plain, non-urgent request. */
export function selfTestBody(): string {
  return JSON.stringify({
    submission_id: randomUUID(),
    name: "myTriage self-test",
    email: "self-test@example.com",
    message: "Self-test (no action needed): the kitchen tap drips a little. Could someone look at it next week?",
  });
}

/** Whether it's time for a new self-test. */
export async function selfTestDue(db: Db): Promise<boolean> {
  const [r] = await db.query(`select 1 from messages where source = 'selftest' and received_at > now() - interval '${SELF_TEST_EVERY}'`);
  return !r;
}

/** Sends the self-test to the app's own form intake, as a customer's browser would. */
export async function sendSelfTest(appUrl: string, secret: string, fetcher: typeof fetch = fetch): Promise<void> {
  const res = await fetcher(`${appUrl}/api/intake/form`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${secret}`, [SELF_TEST_HEADER]: "1" },
    body: selfTestBody(),
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status !== 202) throw new Error(`the form intake answered ${res.status}`);
}

/**
 * Alerts once for each self-test the AI hasn't labeled in time, and once when the
 * self-test passes again after a failure.
 */
export async function checkSelfTest(db: Db, c: Connectors): Promise<number> {
  let sent = 0;
  const late = await db.query<{ id: string; received_at: Date; job_status: string | null; last_error: string | null; label_error: string | null }>(
    `select m.id, m.received_at, j.status as job_status, j.last_error, l.error as label_error
       from messages m
       left join jobs j on j.message_id = m.id and j.kind = 'process'
       left join lateral (select error from labels where message_id = m.id order by created_at desc limit 1) l on true
      where m.source = 'selftest'
        and m.received_at < now() - interval '${LABEL_WITHIN}' and m.received_at > now() - interval '3 hours'
        and not exists (select 1 from labels x where x.message_id = m.id and x.model is not null and x.error is null)
        and not exists (select 1 from alerts a where a.key = 'selftest:' || m.id)`);
  for (const r of late) {
    const why = r.last_error ?? r.label_error ?? (r.job_status === "queued" ? "it is still waiting to be labeled" : `job ${r.job_status ?? "missing"}`);
    if (await sendAlert(db, c, {
      key: `selftest:${r.id}`, kind: "selftest", messageId: r.id, slack: true,
      subject: "Self-test failed: a test message wasn't labeled within 10 minutes",
      body: `The hourly test message sent at ${r.received_at.toISOString().slice(11, 16)} UTC hasn't been labeled by the AI. Real messages are still saved, but may not be labeled or sent on.\nWhy: ${why}`,
    })) sent++;
  }

  // Once a self-test passes after a failure, say so once.
  const [last] = await db.query<{ kind: string; created_at: Date }>(
    `select kind, created_at from alerts where kind in ('selftest', 'selftest_ok') order by created_at desc, id desc limit 1`);
  if (last?.kind === "selftest") {
    const [ok] = await db.query<{ id: string }>(
      `select m.id from messages m
        where m.source = 'selftest' and m.received_at > $1
          and exists (select 1 from labels x where x.message_id = m.id and x.model is not null and x.error is null)
        order by m.received_at limit 1`, [last.created_at]);
    if (ok && await sendAlert(db, c, {
      key: `selftest_ok:${ok.id}`, kind: "selftest_ok", messageId: null, slack: true,
      subject: "Self-test passing again", body: "The latest hourly test message was labeled normally.",
    })) sent++;
  }
  return sent;
}

/** Deletes self-tests older than a week. Runs even with the self-test off, to clear old ones. */
export async function clearOldSelfTests(db: Db): Promise<void> {
  await db.query(`update alerts set message_id = null where message_id in (select id from messages where source = 'selftest' and received_at < now() - interval '${KEEP_FOR}')`);
  for (const t of ["labels", "jobs"]) {
    await db.query(`delete from ${t} where message_id in (select id from messages where source = 'selftest' and received_at < now() - interval '${KEEP_FOR}')`);
  }
  await db.query(`delete from messages where source = 'selftest' and received_at < now() - interval '${KEEP_FOR}'`);
}
