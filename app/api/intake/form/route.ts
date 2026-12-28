import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { saveAndQueue } from "@/lib/intake";
import { formSubmission, MAX_FORM_BYTES } from "@/lib/form";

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
  return NextResponse.json(result, { status: result.duplicate ? 200 : 202 });
}
