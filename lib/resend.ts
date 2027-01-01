import { Resend } from "resend";
import type { EmailInbox } from "./email.ts";
import type { VerifyWebhook } from "./email-intake.ts";

function client(): Resend {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("RESEND_API_KEY is not set");
  return new Resend(key);
}

/** Real Resend calls. Kept apart so tests use fakes. */
export function resendInbox(): EmailInbox {
  const r = client();
  return {
    async get(emailId) {
      // 'cid' keeps inline images as references instead of large base64 blobs in the HTML.
      const { data, error } = await r.emails.receiving.get(emailId, { html_format: "cid" });
      if (error) throw new Error(error.message);
      return data;
    },
    async download(emailId, attachmentId) {
      // The download link is signed and short-lived, so a fresh one is asked for each time.
      const { data, error } = await r.emails.receiving.attachments.get({ emailId, id: attachmentId });
      if (error || !data) throw new Error(error?.message ?? "No attachment");
      const res = await fetch(data.download_url, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`Attachment download failed: ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}

export function resendVerifier(): VerifyWebhook {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) throw new Error("RESEND_WEBHOOK_SECRET is not set");
  const r = client();
  return (payload, headers) => r.webhooks.verify({ payload, headers, webhookSecret: secret });
}
