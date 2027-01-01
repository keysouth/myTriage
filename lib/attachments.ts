import type { Db } from "./db-types.ts";

/** Largest file stored. Bigger ones are noted and go to review. */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
/** Most attachment text passed to the AI, across all files. */
export const MAX_ATTACHMENT_CHARS = 8_000;

export type ReadStatus = "read" | "no_text" | "unsupported" | "too_large" | "failed";

export interface AttachmentMeta {
  id: string;
  filename: string | null;
  content_type: string;
  size?: number;
  content_disposition?: string | null;
}

/** Downloads one attachment of a received email. */
export type DownloadAttachment = (emailId: string, attachmentId: string) => Promise<Uint8Array>;

const isPdf = (a: { content_type: string; filename: string | null }) =>
  a.content_type === "application/pdf" || /\.pdf$/i.test(a.filename ?? "");
const isText = (a: { content_type: string }) => a.content_type.startsWith("text/plain");
const isImage = (a: { content_type: string }) => a.content_type.startsWith("image/");

/** Inline images (logos, signatures) are part of the email's look, not something the customer sent. */
export const isRealAttachment = (a: AttachmentMeta) => !(isImage(a) && a.content_disposition === "inline");

/**
 * Reads text from a file with code, not the AI (Req2-R4). A PDF with no text layer is a
 * scan (Req2-R5): it is marked no_text so the message goes to review.
 */
export async function readText(a: { content_type: string; filename: string | null }, bytes: Uint8Array): Promise<{ status: ReadStatus; text: string | null }> {
  try {
    if (isPdf(a)) {
      const { extractText } = await import("unpdf");
      const { text } = await extractText(new Uint8Array(bytes), { mergePages: true });
      const t = text.replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
      return t.length >= 20 ? { status: "read", text: t } : { status: "no_text", text: null };
    }
    if (isText(a)) return { status: "read", text: new TextDecoder().decode(bytes).trim() };
    return { status: "unsupported", text: null };
  } catch {
    return { status: "failed", text: null };
  }
}

/** Stores each real attachment once, with its text. Safe to run again after a failure. */
export async function storeAttachments(
  db: Db, messageId: string, emailId: string, metas: AttachmentMeta[], download: DownloadAttachment | null,
): Promise<void> {
  const done = new Set((await db.query<{ external_id: string }>(
    `select external_id from attachments where message_id = $1`, [messageId])).map((r) => r.external_id));
  for (const a of metas.filter(isRealAttachment)) {
    if (done.has(a.id)) continue;
    let bytes: Uint8Array | null = null;
    let read: { status: ReadStatus; text: string | null };
    if ((a.size ?? 0) > MAX_ATTACHMENT_BYTES) {
      read = { status: "too_large", text: null };
    } else {
      if (!download) throw new Error("No way to download attachments (RESEND_API_KEY missing?)");
      bytes = await download(emailId, a.id); // a failure here retries the whole job
      read = bytes.byteLength > MAX_ATTACHMENT_BYTES ? { status: "too_large", text: null } : await readText(a, bytes);
      if (read.status === "too_large") bytes = null;
    }
    await db.query(
      `insert into attachments (message_id, external_id, filename, content_type, size, content, text, read_status)
       values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict (message_id, external_id) do nothing`,
      [messageId, a.id, a.filename, a.content_type, a.size ?? bytes?.byteLength ?? null, bytes, read.text, read.status],
    );
  }
}

export interface StoredAttachment {
  filename: string | null;
  content_type: string;
  text: string | null;
  read_status: ReadStatus;
}

export const storedAttachments = (db: Db, messageId: string) =>
  db.query<StoredAttachment>(
    `select filename, content_type, text, read_status from attachments where message_id = $1 order by created_at, filename`,
    [messageId],
  );

const NOTES: Record<ReadStatus, string> = {
  read: "",
  no_text: "(scanned or image-only PDF: no text could be read)",
  unsupported: "(file type not read)",
  too_large: "(too large to read)",
  failed: "(could not be read)",
};

/** The attachments as one block for the labeler, capped in length. */
export function attachmentBlock(list: StoredAttachment[]): string | null {
  if (!list.length) return null;
  let left = MAX_ATTACHMENT_CHARS;
  return list.map((a) => {
    const name = a.filename ?? a.content_type;
    if (a.read_status !== "read" || !a.text) return `--- ${name} ${NOTES[a.read_status]}`;
    const t = a.text.slice(0, Math.max(0, left));
    left -= t.length;
    return `--- ${name}\n${t}${t.length < a.text.length ? "\n(text cut short)" : ""}`;
  }).join("\n");
}

/** Req2-R5: a file the customer sent that code couldn't read goes to review. */
export const hasUnreadable = (list: StoredAttachment[]) => list.some((a) => a.read_status !== "read");
