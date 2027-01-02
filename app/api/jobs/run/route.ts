import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { labelProvider, textReader } from "@/lib/ai";
import { db } from "@/lib/db";
import { resendInbox } from "@/lib/resend";
import { checkAlerts, sendAlert } from "@/lib/alerts";
import { connectorsFromEnv, runDeliveries } from "@/lib/deliveries";
import { checkSelfTest, clearOldSelfTests, selfTestDue, selfTestEnabled, sendSelfTest } from "@/lib/selftest";
import { runJobs } from "@/lib/worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

/**
 * Backstop for the queue: labels anything still waiting, including retries and jobs
 * whose after() run was lost. Call it on a schedule with "Authorization: Bearer $CRON_SECRET".
 */
export async function GET(req: Request) {
  if (!authorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const counts = await runJobs(db(), labelProvider(), {
    limit: 20,
    // Needed only for email attachments; without it those jobs retry and are set aside.
    inbox: process.env.RESEND_API_KEY ? resendInbox() : null,
    reader: textReader(),
  });
  // Then anything waiting to go to Slack or the CRM, including retries after an outage.
  const c = connectorsFromEnv();
  const deliveries = await runDeliveries(db(), c, { limit: 40 });
  // Then alerts: set-aside messages, urgent posts Slack refuses, CRM writes failing for a day.
  const selfTestOn = selfTestEnabled();
  const alerts = await checkAlerts(db(), c) + (selfTestOn ? await checkSelfTest(db(), c) : 0);
  await clearOldSelfTests(db());
  // Ops-R3 (only with SELF_TEST=on): once an hour, the app sends itself a test message
  // through its own form intake.
  let selfTest: string | null = selfTestOn ? null : "off";
  if (selfTestOn && await selfTestDue(db())) {
    try {
      await sendSelfTest(c.appUrl, process.env.CRON_SECRET!);
      selfTest = "sent";
    } catch (e) {
      selfTest = `failed: ${e instanceof Error ? e.message : e}`;
      const hour = new Date().toISOString().slice(0, 13);
      await sendAlert(db(), c, {
        key: `selftest_send:${hour}`, kind: "selftest", messageId: null, slack: true,
        subject: "Self-test failed: the app couldn't send itself a test message",
        body: `Posting to ${c.appUrl}/api/intake/form failed (${selfTest.slice(8)}). Customers' form messages may not be getting through. Check APP_URL and the site.`,
      });
    }
  }
  return NextResponse.json({ ...counts, deliveries, alerts, selfTest });
}
