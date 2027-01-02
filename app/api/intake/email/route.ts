import { after, NextResponse } from "next/server";
import { labelProvider, textReader } from "@/lib/ai";
import { db } from "@/lib/db";
import { receiveEmailWebhook } from "@/lib/email-intake";
import { resendInbox, resendVerifier } from "@/lib/resend";
import { connectorsFromEnv, deliverSoon } from "@/lib/deliveries";
import { runJobs } from "@/lib/worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Resend calls this when an email arrives (event email.received). */
export async function POST(req: Request) {
  const payload = await req.text(); // raw text: the signature covers the exact bytes
  const inbox = resendInbox();
  const result = await receiveEmailWebhook(db(), inbox, resendVerifier(), payload, req.headers);
  if ("saved" in result && !result.saved.duplicate) {
    const id = result.saved.id;
    // Same as the form: label right after replying; /api/jobs/run is the backstop.
    after(() =>
      runJobs(db(), labelProvider(), { messageId: id, limit: 1, inbox, reader: textReader() })
        // Then Slack and the CRM (Req5-R1: #urgent within two minutes), and any alerts due.
        .then(() => deliverSoon(db(), connectorsFromEnv(), id))
        .catch((e) => console.error("processing after intake failed", e)),
    );
  }
  if (result.status === 502) console.error("email intake:", result.error);
  return NextResponse.json(result, { status: result.status });
}
