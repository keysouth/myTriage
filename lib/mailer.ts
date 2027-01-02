import { Resend } from "resend";

/** Sends a sign-in link from the verified Resend domain. */
export async function sendLoginLink(to: string, url: string): Promise<void> {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.MAIL_FROM;
  if (!key || !from) throw new Error("RESEND_API_KEY and MAIL_FROM must be set to send sign-in links");
  const { error } = await new Resend(key).emails.send({
    from,
    to: [to],
    subject: "Your myTriage sign-in link",
    text: `Sign in to myTriage:\n\n${url}\n\nThe link works once and expires in 15 minutes. If you didn't ask for it, ignore this email.`,
  });
  if (error) throw new Error(error.message);
}

export type Mailer = (to: string[], subject: string, text: string, idempotencyKey: string) => Promise<void>;

/** Sends alert emails (Req5-R5, and system alerts when Slack is down). */
export function alertMailer(): Mailer | null {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.MAIL_FROM;
  if (!key || !from) return null;
  const resend = new Resend(key);
  return async (to, subject, text, idempotencyKey) => {
    const { error } = await resend.emails.send({ from, to, subject, text }, { idempotencyKey });
    if (error) throw new Error(error.message);
  };
}
