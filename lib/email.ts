import { z } from "zod";

/**
 * The parts of a Resend received email the app reads. The whole email, as Resend
 * returned it, is what gets saved (Req1-R2); this is only checked on the way in.
 */
export const receivedEmail = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  subject: z.string().nullable().optional(),
  text: z.string().nullable().optional(),
  html: z.string().nullable().optional(),
  headers: z.record(z.string(), z.string()).nullable().optional(),
  message_id: z.string().nullable().optional(),
  attachments: z.array(z.object({
    id: z.string(),
    filename: z.string().nullable(),
    content_type: z.string(),
    size: z.number().optional(),
    content_disposition: z.string().nullable().optional(),
  })).default([]),
});
export type ReceivedEmail = z.infer<typeof receivedEmail>;

/** Fetches a received email's full content. Resend's webhook carries only metadata. */
export interface EmailInbox {
  get(emailId: string): Promise<unknown>;
  /** Downloads one attachment's bytes. */
  download(emailId: string, attachmentId: string): Promise<Uint8Array>;
}

/** Message-IDs compared without angle brackets or case, as mail clients vary. */
export function normalizeMessageId(id: string): string {
  return id.trim().replace(/^<|>$/g, "").toLowerCase();
}

/** "Evelyn Hart <EHart@Example.com>" -> name and lower-case address. */
export function parseFrom(from: string): { name: string | null; email: string | null } {
  const m = from.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  const email = (m ? m[2] : from).trim().toLowerCase();
  return { name: m?.[1].trim() || null, email: email.includes("@") ? email : null };
}

function header(headers: Record<string, string> | null | undefined, name: string): string {
  if (!headers) return "";
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key ? headers[key] : "";
}

/** The sender. Resend's `from` field is the bare address, so the From header is read first for the name. */
export function sender(e: ReceivedEmail): { name: string | null; email: string | null } {
  const fromHeader = parseFrom(header(e.headers, "from"));
  const fromField = parseFrom(e.from);
  return { name: fromHeader.name ?? fromField.name, email: fromField.email ?? fromHeader.email };
}

/** The earlier messages this email answers, most direct first: In-Reply-To, then References newest first. */
export function threadRefs(e: ReceivedEmail): string[] {
  const ids = (s: string) => s.match(/<[^>]+>/g) ?? (s.trim() ? [s.trim()] : []);
  const refs = [...ids(header(e.headers, "in-reply-to")), ...ids(header(e.headers, "references")).reverse()];
  return [...new Set(refs.map(normalizeMessageId))];
}

/** The text to label: the plain-text body, or the HTML with tags removed. */
export function emailBody(e: ReceivedEmail): string {
  if (e.text?.trim()) return e.text.trim();
  return (e.html ?? "")
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/p>|<\/div>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ").replace(/ *\n[\s]*/g, "\n").trim();
}

export const MAX_BODY_CHARS = 10_000;
