import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { Resend } from "resend";
import { describe, expect, it } from "vitest";
import type { LabelProvider, TextReader } from "@/lib/ai/provider";
import { emailBody, normalizeMessageId, parseFrom, receivedEmail, sender, threadRefs, type EmailInbox } from "@/lib/email";
import { receiveEmailWebhook, type VerifyWebhook } from "@/lib/email-intake";
import { runJobs } from "@/lib/worker";
import { testDb } from "./helpers";
import { makePdf } from "./pdf";

// A made-up signing secret, in Resend's format, for these tests only.
const SECRET = `whsec_${randomBytes(24).toString("base64")}`;
const verify: VerifyWebhook = (payload, headers) =>
  new Resend("re_test_only").webhooks.verify({ payload, headers, webhookSecret: SECRET });

/** Signs a payload the way Resend does (Standard Webhooks). */
function signed(payload: string, secret = SECRET): Headers {
  const id = `msg_${randomUUID()}`;
  const ts = Math.floor(Date.now() / 1000).toString();
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const sig = createHmac("sha256", key).update(`${id}.${ts}.${payload}`).digest("base64");
  return new Headers({ "svix-id": id, "svix-timestamp": ts, "svix-signature": `v1,${sig}` });
}

function email(over: Record<string, unknown> = {}) {
  return {
    object: "email", id: randomUUID(), to: ["help@quillmoor.test"], from: "Evelyn Hart <EHart@Example.com>",
    created_at: new Date().toISOString(), subject: "No heat", text: "No heat since last night. Call 555-010-0109.",
    html: null, headers: {}, message_id: `<${randomUUID()}@mail.example.com>`, attachments: [], ...over,
  };
}

const files = new Map<string, Uint8Array>();
let downloadsFail = false;
const inboxOf = (...emails: ReturnType<typeof email>[]): EmailInbox => ({
  async get(id) {
    const e = emails.find((x) => x.id === id);
    if (!e) throw new Error("not found");
    return e;
  },
  async download(_emailId, attachmentId) {
    const f = files.get(attachmentId);
    if (!f || downloadsFail) throw new Error("download failed");
    return f;
  },
});
const event = (emailId: string) => JSON.stringify({ type: "email.received", created_at: new Date().toISOString(), data: { email_id: emailId } });

describe("email helpers", () => {
  it("reads the sender's name and address", () => {
    expect(parseFrom("Evelyn Hart <EHart@Example.com>")).toEqual({ name: "Evelyn Hart", email: "ehart@example.com" });
    expect(parseFrom('"Hart, Evelyn" <e@x.com>')).toEqual({ name: "Hart, Evelyn", email: "e@x.com" });
    expect(parseFrom("e@x.com")).toEqual({ name: null, email: "e@x.com" });
  });

  it("takes the sender's name from the From header, as Resend's from field is the bare address", () => {
    const e = receivedEmail.parse(email({ from: "ehart@example.com", headers: { from: "Evelyn Hart <ehart@example.com>" } }));
    expect(sender(e)).toEqual({ name: "Evelyn Hart", email: "ehart@example.com" });
  });

  it("finds the emails a reply answers, most direct first", () => {
    const e = receivedEmail.parse(email({ headers: { "In-Reply-To": "<B@x>", References: "<A@x> <B@x>" } }));
    expect(threadRefs(e)).toEqual(["b@x", "a@x"]);
    expect(normalizeMessageId("<Abc@X>")).toBe("abc@x");
  });

  it("falls back to the HTML body without tags", () => {
    const e = receivedEmail.parse(email({ text: null, html: "<p>Hi &amp; hello</p><style>p{}</style><div>Leak</div>" }));
    expect(emailBody(e)).toBe("Hi & hello\nLeak");
  });
});

describe("receiveEmailWebhook (Req1-R1)", () => {
  it("refuses a call without a valid signature", async () => {
    const db = await testDb();
    const e = email();
    const body = event(e.id);
    expect((await receiveEmailWebhook(db, inboxOf(e), verify, body, new Headers())).status).toBe(400);
    const forged = signed(body, `whsec_${randomBytes(24).toString("base64")}`);
    expect((await receiveEmailWebhook(db, inboxOf(e), verify, body, forged)).status).toBe(400);
    expect(await db.query("select 1 from messages")).toHaveLength(0);
  });

  it("ignores other event types", async () => {
    const db = await testDb();
    const body = JSON.stringify({ type: "email.delivered", data: { email_id: "x" } });
    expect(await receiveEmailWebhook(db, inboxOf(), verify, body, signed(body))).toEqual({ status: 200, ignored: "email.delivered" });
  });

  it("answers 502 when the email can't be fetched, so Resend tries again", async () => {
    const db = await testDb();
    const body = event("missing");
    expect((await receiveEmailWebhook(db, inboxOf(), verify, body, signed(body))).status).toBe(502);
    expect(await db.query("select 1 from messages")).toHaveLength(0);
  });

  it("saves the full email as fetched and queues it; a repeat is saved once (Req1-R3)", async () => {
    const db = await testDb();
    const e = email();
    const body = event(e.id);
    const first = await receiveEmailWebhook(db, inboxOf(e), verify, body, signed(body));
    expect(first.status).toBe(202);
    const again = await receiveEmailWebhook(db, inboxOf(e), verify, body, signed(body));
    expect(again).toMatchObject({ status: 200, saved: { duplicate: true } });
    const rows = await db.query<{ source: string; external_id: string; raw_body: string }>("select source, external_id, raw_body from messages");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: "email", external_id: normalizeMessageId(e.message_id) });
    expect(JSON.parse(rows[0].raw_body)).toEqual(e);
    expect(await db.query("select 1 from jobs where status = 'queued'")).toHaveLength(1);
  });
});

// --- the worker side: email reading, threads, customers, history ---

const prompts: string[] = [];
const ok: LabelProvider = {
  model: "fake",
  async complete(req) {
    prompts.push(req.user);
    return { type: "Repair", urgency: "Urgent", reason: 'Says "no heat".', name: null, phone: "555-010-0109", address: null, problem: "No heat" };
  },
};

async function receive(db: Awaited<ReturnType<typeof testDb>>, e: ReturnType<typeof email>, reader: TextReader | null = null) {
  const body = event(e.id);
  const r = await receiveEmailWebhook(db, inboxOf(e), verify, body, signed(body));
  if (!("saved" in r)) throw new Error(`not saved: ${JSON.stringify(r)}`);
  await runJobs(db, ok, { messageId: r.saved.id, inbox: inboxOf(e), reader });
  return r.saved.id;
}

const msg = (db: Awaited<ReturnType<typeof testDb>>, id: string) =>
  db.query<{ customer_id: string | null; customer_match: string | null; reply_to_id: string | null }>(
    "select customer_id, customer_match, reply_to_id from messages where id = $1", [id]).then((r) => r[0]);

describe("processing emails", () => {
  it("labels an email; the From name and address are kept out of the AI prompt", async () => {
    const db = await testDb();
    prompts.length = 0;
    const id = await receive(db, email());
    const [l] = await db.query<Record<string, unknown>>("select type, contact_name, contact_email, contact_phone from labels where message_id = $1", [id]);
    expect(l).toEqual({ type: "Repair", contact_name: "Evelyn Hart", contact_email: "ehart@example.com", contact_phone: "555-010-0109" });
    expect(prompts[0]).toContain("Channel: email");
    expect(prompts[0]).toContain("Subject: No heat");
    expect(prompts[0]).not.toMatch(/ehart@example\.com|Evelyn Hart/i);
  });

  it("puts a reply under the email it answers (Req1-R5)", async () => {
    const db = await testDb();
    const first = email();
    const firstId = await receive(db, first);
    const replyId = await receive(db, email({ subject: "Re: No heat", headers: { "In-Reply-To": first.message_id } }));
    expect((await msg(db, replyId)).reply_to_id).toBe(firstId);
    expect((await msg(db, firstId)).reply_to_id).toBeNull();
  });

  it("creates a customer, then matches the next message by email and later by phone (Req1-R4)", async () => {
    const db = await testDb();
    const a = await msg(db, await receive(db, email()));
    expect(a.customer_match).toBe("new");
    const b = await msg(db, await receive(db, email({ from: "ehart@example.com" })));
    expect(b).toMatchObject({ customer_match: "matched", customer_id: a.customer_id });
    // The phone the AI found in the first email was remembered, so a form message with it matches.
    const { saveAndQueue } = await import("@/lib/intake");
    const raw = JSON.stringify({ submission_id: randomUUID(), name: "E. Hart", phone: "+1 (555) 010-0109", message: "Still cold" });
    const { id } = await saveAndQueue(db, { source: "form", externalId: randomUUID(), rawBody: raw, contentType: "application/json" });
    await runJobs(db, ok, { messageId: id });
    expect(await msg(db, id)).toMatchObject({ customer_match: "matched", customer_id: a.customer_id });
  });

  it("sends a message from a shared email address to review instead of guessing (Req1-R4)", async () => {
    const db = await testDb();
    const one = await db.query<{ id: string }>("insert into customers (name) values ('Tenant A'), ('Tenant B') returning id");
    for (const c of one) {
      await db.query("insert into customer_identities (customer_id, kind, value) values ($1, 'email', 'office@pm.example')", [c.id]);
    }
    const id = await receive(db, email({ from: "Property Office <office@pm.example>" }));
    expect(await msg(db, id)).toMatchObject({ customer_match: "unclear", customer_id: null });
    const [l] = await db.query<{ review: string[] }>("select review from labels where message_id = $1", [id]);
    expect(l.review).toContain("customer_unclear");
  });

  it("passes the customer's messages from the past 12 months to the labeler (Req1-R6)", async () => {
    const db = await testDb();
    const oldId = await receive(db, email({ subject: "Old" }));
    await db.query("update messages set received_at = now() - interval '13 months' where id = $1", [oldId]);
    await receive(db, email({ subject: "Recent" }));
    prompts.length = 0;
    await receive(db, email({ subject: "Third" }));
    const p = prompts[0];
    expect(p).toContain("<earlier_messages>");
    expect(p.match(/^- \d{4}-\d{2}-\d{2} email: Repair, Urgent - No heat$/gm)).toHaveLength(1);
  });

  it("tells the labeler when there are no earlier messages", async () => {
    const db = await testDb();
    prompts.length = 0;
    await receive(db, email());
    expect(prompts[0]).toContain("Earlier messages from this customer (past 12 months): none");
  });
});

describe("email attachments (Req2-R4, Req2-R5)", () => {
  const attach = (id: string, filename: string, content_type = "application/pdf", extra = {}) =>
    ({ id, filename, content_type, size: files.get(id)?.byteLength ?? 100, content_disposition: "attachment", ...extra });

  it("stores a typed PDF, reads its text with code and passes it to the labeler", async () => {
    const db = await testDb();
    files.set("a1", makePdf(["Service request form", "Name: Rosa Diaz", "Phone: 555-010-0177", "Water heater leaking in basement"]));
    prompts.length = 0;
    const id = await receive(db, email({ text: "Form attached.", attachments: [attach("a1", "request.pdf")] }));
    const [a] = await db.query<{ read_status: string; text: string; content: Uint8Array }>(
      "select read_status, text, content from attachments where message_id = $1", [id]);
    expect(a.read_status).toBe("read");
    expect(a.text).toContain("Rosa Diaz");
    expect(a.content.byteLength).toBe(files.get("a1")!.byteLength);
    expect(prompts[0]).toMatch(/<attachments>\n--- request\.pdf\n[\s\S]*Water heater leaking[\s\S]*<\/attachments>/);
    const [l] = await db.query<{ review: string[]; contact_phone: string }>("select review, contact_phone from labels where message_id = $1", [id]);
    expect(l.review).toEqual([]);
    // The fake AI's phone is kept only because it appears in the attachment text.
    expect(l.contact_phone).toBeNull();
  });

  it("sends a scanned PDF (no text layer) to review", async () => {
    const db = await testDb();
    files.set("s1", makePdf(null));
    prompts.length = 0;
    const id = await receive(db, email({ text: "Photo of the form attached.", attachments: [attach("s1", "scan.pdf")] }));
    const [a] = await db.query<{ read_status: string }>("select read_status from attachments where message_id = $1", [id]);
    expect(a.read_status).toBe("no_text");
    expect(prompts[0]).toContain("--- scan.pdf (scanned or image-only PDF: no text could be read)");
    const [l] = await db.query<{ review: string[] }>("select review from labels where message_id = $1", [id]);
    expect(l.review).toContain("attachment_unreadable");
  });

  // Req2-R5 with decision A (2027-01-01): the AI reads scans and photos.
  const reads: { contentType: string; filename: string | null }[] = [];
  const reader = (answer: string | Error): TextReader => ({
    model: "fake-reader",
    async read(f) {
      reads.push({ contentType: f.contentType, filename: f.filename });
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  const scanned = "SERVICE REQUEST\nName: Rosa Diaz\nProblem: furnace makes a banging noise";

  it("has the AI read a scanned PDF, and passes its text to the labeler without review", async () => {
    const db = await testDb();
    files.set("s2", makePdf(null));
    prompts.length = 0; reads.length = 0;
    const id = await receive(db, email({ text: "Form attached.", attachments: [attach("s2", "scan.pdf")] }), reader(scanned));
    expect(reads).toEqual([{ contentType: "application/pdf", filename: "scan.pdf" }]);
    const [a] = await db.query<{ read_status: string; read_by: string; text: string }>("select read_status, read_by, text from attachments where message_id = $1", [id]);
    expect(a).toEqual({ read_status: "read", read_by: "fake-reader", text: scanned });
    expect(prompts[0]).toContain("--- scan.pdf\nSERVICE REQUEST");
    const [l] = await db.query<{ review: string[] }>("select review from labels where message_id = $1", [id]);
    expect(l.review).not.toContain("attachment_unreadable");
  });

  it("has the AI read a photo of a form", async () => {
    const db = await testDb();
    files.set("p1", new Uint8Array([0xff, 0xd8, 0xff, 0xe0]));
    reads.length = 0;
    const id = await receive(db, email({ attachments: [attach("p1", "IMG_2041.jpg", "image/jpeg")] }), reader(scanned));
    expect(reads[0].contentType).toBe("image/jpeg");
    const [a] = await db.query<{ read_status: string }>("select read_status from attachments where message_id = $1", [id]);
    expect(a.read_status).toBe("read");
  });

  it("sends the file to review when the AI finds no text or fails, and still labels the message", async () => {
    for (const answer of ["", new Error("OpenAI 503")]) {
      const db = await testDb();
      files.set("s3", makePdf(null));
      const id = await receive(db, email({ attachments: [attach("s3", "scan.pdf")] }), reader(answer));
      const [a] = await db.query<{ read_status: string; read_by: string | null }>("select read_status, read_by from attachments where message_id = $1", [id]);
      expect(a).toEqual({ read_status: "no_text", read_by: null });
      const [l] = await db.query<{ review: string[]; urgency: string }>("select review, urgency from labels where message_id = $1", [id]);
      expect(l.review).toContain("attachment_unreadable");
      expect(l.urgency).toBe("Urgent"); // "No heat" in the body: the file never holds that up
    }
  });

  it("doesn't send long scans to the AI, to keep the bill down", async () => {
    const db = await testDb();
    files.set("s4", makePdf(null, 6));
    reads.length = 0;
    const id = await receive(db, email({ attachments: [attach("s4", "big-scan.pdf")] }), reader(scanned));
    expect(reads).toEqual([]);
    const [a] = await db.query<{ read_status: string }>("select read_status from attachments where message_id = $1", [id]);
    expect(a.read_status).toBe("no_text");
  });

  it("marks typed PDFs as read by code, without calling the AI", async () => {
    const db = await testDb();
    files.set("t1", makePdf(["Service request form", "Name: Rosa Diaz", "Problem: dripping tap"]));
    reads.length = 0;
    const id = await receive(db, email({ attachments: [attach("t1", "typed.pdf")] }), reader(scanned));
    expect(reads).toEqual([]);
    const [a] = await db.query<{ read_by: string }>("select read_by from attachments where message_id = $1", [id]);
    expect(a.read_by).toBe("code");
  });

  it("ignores inline images such as a logo in the signature", async () => {
    const db = await testDb();
    const id = await receive(db, email({ attachments: [attach("logo", "logo.png", "image/png", { content_disposition: "inline" })] }));
    expect(await db.query("select 1 from attachments where message_id = $1", [id])).toHaveLength(0);
    const [l] = await db.query<{ review: string[] }>("select review from labels where message_id = $1", [id]);
    expect(l.review).not.toContain("attachment_unreadable");
  });

  it("retries when a download fails, and stores each file once", async () => {
    const db = await testDb();
    files.set("r1", makePdf(["Invoice 2291", "Amount due: $180.00 for furnace service"]));
    const e = email({ attachments: [attach("r1", "invoice.pdf")] });
    const body = event(e.id);
    const r = await receiveEmailWebhook(db, inboxOf(e), verify, body, signed(body));
    if (!("saved" in r)) throw new Error("not saved");
    downloadsFail = true;
    expect(await runJobs(db, ok, { messageId: r.saved.id, inbox: inboxOf(e) })).toEqual({ labeled: 0, retrying: 1, set_aside: 0 });
    downloadsFail = false;
    await db.query("update jobs set run_after = now()");
    expect(await runJobs(db, ok, { messageId: r.saved.id, inbox: inboxOf(e) })).toEqual({ labeled: 1, retrying: 0, set_aside: 0 });
    expect(await db.query("select 1 from attachments where message_id = $1", [r.saved.id])).toHaveLength(1);
  });
});
