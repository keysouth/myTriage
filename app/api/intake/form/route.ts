import { after, NextResponse } from "next/server";
import { labelProvider } from "@/lib/ai";
import { db } from "@/lib/db";
import { saveAndQueue } from "@/lib/intake";
import { formSubmission, MAX_FORM_BYTES } from "@/lib/form";
import { connectorsFromEnv, deliverSoon } from "@/lib/deliveries";
import { runJobs } from "@/lib/worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Receives the website form. Saves the body exactly as sent, then queues it. */
export async function POST(req: Request) {
  const contentType = req.headers.get("content-type");
  if (!contentType?.startsWith("application/json")) {
    return NextResponse.json({ error: "Send JSON" }, { status: 415 });
  }
  const raw = await req.text();
  if (Buffer.byteLength(raw) > MAX_FORM_BYTES) {
    return NextResponse.json({ error: "Message too large" }, { status: 413 });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const form = formSubmission.safeParse(parsed);
  if (!form.success) {
    return NextResponse.json(
      { error: "Check the form", issues: form.error.issues.map((i) => i.message) },
      { status: 422 },
    );
  }

  const result = await saveAndQueue(db(), {
    source: "form",
    externalId: form.data.submission_id,
    rawBody: raw,
    contentType,
  });
  if (!result.duplicate) {
    // Label it right after the reply is sent (Req2-R1: within a minute). If this is lost,
    // the job stays queued and /api/jobs/run picks it up.
    after(() =>
      runJobs(db(), labelProvider(), { messageId: result.id, limit: 1 })
        // Then Slack and the CRM (Req5-R1: #urgent within two minutes), and any alerts due.
        .then(() => deliverSoon(db(), connectorsFromEnv(), result.id))
        .catch((e) => console.error("processing after intake failed", e)),
    );
  }
  return NextResponse.json(result, { status: result.duplicate ? 200 : 202 });
}
