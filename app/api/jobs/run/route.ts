import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { labelProvider, textReader } from "@/lib/ai";
import { db } from "@/lib/db";
import { resendInbox } from "@/lib/resend";
import { checkAlerts } from "@/lib/alerts";
import { connectorsFromEnv, runDeliveries } from "@/lib/deliveries";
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
  const alerts = await checkAlerts(db(), c);
  return NextResponse.json({ ...counts, deliveries, alerts });
}
