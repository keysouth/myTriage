import type { Db } from "./db-types.ts";
import { normalizeMessageId, receivedEmail, type EmailInbox } from "./email.ts";
import { saveAndQueue, type SaveResult } from "./intake.ts";

/** Checks the webhook's signature and returns the event, or throws. */
export type VerifyWebhook = (payload: string, headers: { id: string; timestamp: string; signature: string }) => unknown;

export type EmailWebhookResult =
  | { status: 400; error: string }
  | { status: 200; ignored: string }
  | { status: 502; error: string }
  | { status: 200 | 202; saved: SaveResult };

/**
 * Handles one call from Resend (Req1-R1). Only signed calls are accepted. The webhook
 * carries metadata only, so the full email is fetched before saving; if that fails the
 * call answers 502 and Resend tries again later (it retries for about a day), so nothing
 * is lost. A repeated email (same Message-ID) is saved once (Req1-R3).
 */
export async function receiveEmailWebhook(
  db: Db,
  inbox: EmailInbox,
  verify: VerifyWebhook,
  payload: string,
  headers: Headers,
): Promise<EmailWebhookResult> {
  let event: { type?: string; data?: { email_id?: string } };
  try {
    event = verify(payload, {
      id: headers.get("svix-id") ?? headers.get("webhook-id") ?? "",
      timestamp: headers.get("svix-timestamp") ?? headers.get("webhook-timestamp") ?? "",
      signature: headers.get("svix-signature") ?? headers.get("webhook-signature") ?? "",
    }) as typeof event;
  } catch {
    return { status: 400, error: "Invalid signature" };
  }
  if (event.type !== "email.received") return { status: 200, ignored: event.type ?? "unknown" };
  const emailId = event.data?.email_id;
  if (!emailId) return { status: 400, error: "No email_id" };

  let full: unknown;
  try {
    full = await inbox.get(emailId);
  } catch (e) {
    return { status: 502, error: `Could not fetch the email: ${e instanceof Error ? e.message : e}` };
  }
  const email = receivedEmail.safeParse(full);
  if (!email.success) return { status: 502, error: "Resend returned an email the app can't read" };

  const saved = await saveAndQueue(db, {
    source: "email",
    externalId: email.data.message_id ? normalizeMessageId(email.data.message_id) : `resend:${email.data.id}`,
    rawBody: JSON.stringify(full),
    contentType: "application/json",
  });
  return { status: saved.duplicate ? 200 : 202, saved };
}
