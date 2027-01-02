import type { LabelProvider, TextReader } from "./ai/provider.ts";
import { attachmentBlock, hasUnreadable, storeAttachments, storedAttachments, type AttachmentMeta } from "./attachments.ts";
import { addIdentity, customerHistory, matchCustomer, normalizePhone, type CustomerMatch } from "./customers.ts";
import type { Db } from "./db-types.ts";
import { emailBody, MAX_BODY_CHARS, receivedEmail, sender, threadRefs, type EmailInbox } from "./email.ts";
import { queueDeliveries } from "./deliveries.ts";
import { formSubmission } from "./form.ts";
import { labelMessage, type Decision } from "./labeler.ts";
import type { LabelInput } from "./prompt.ts";
import { shadowMode } from "./review.ts";

/** Req1-R7: after three failed tries a message is set aside (and, from milestone 4, an alert is sent). */
export const MAX_ATTEMPTS = 3;
/** Req1-R8: messages one customer may send in an hour before the rest skip the AI and wait for review. */
export const floodLimit = () => Math.max(1, Number(process.env.FLOOD_LIMIT_PER_HOUR) || 10);

/** Whether this message is past the hourly limit for its customer (counting itself). */
async function isFlooding(db: Db, customerId: string, messageId: string): Promise<boolean> {
  const [r] = await db.query<{ n: number }>(
    `select count(*)::int as n from messages m
      cross join (select received_at as at from messages where id = $2) this
      where m.customer_id = $1 and m.received_at <= this.at and m.received_at > this.at - interval '1 hour'`,
    [customerId, messageId]);
  return r.n > floodLimit();
}

/** A job left 'running' this long is assumed lost (crash, timeout) and taken again. */
const STALE_RUNNING = "5 minutes";

interface StoredMessage {
  source: string;
  raw_body: string;
  customer_id: string | null;
  customer_match: CustomerMatch | null;
}

interface Prepared {
  input: Omit<LabelInput, "safetyRules" | "history">;
  /** Contact details the sender gave outside the message text (form fields, the email's From); these win over what the AI finds. */
  given: { name: string | null; email: string | null; phone: string | null };
  /** Message-IDs of the earlier emails this one replies to (Req1-R5). */
  refs: string[];
  /** For emails: Resend's ID and the attachment list, so the files can be fetched. */
  email?: { id: string; attachments: AttachmentMeta[] };
}

/** Turns a saved message back into what the labeler needs. Throws if it can't. */
export function prepare(m: Pick<StoredMessage, "source" | "raw_body">): Prepared {
  if (m.source === "form" || m.source === "selftest") {
    const f = formSubmission.parse(JSON.parse(m.raw_body));
    return {
      // Only the message text goes to the AI; the form's name, email and phone stay here.
      input: { channel: "form", subject: null, message: f.message, attachment: null },
      given: { name: f.name, email: f.email || null, phone: f.phone || null },
      refs: [],
    };
  }
  if (m.source === "email") {
    const e = receivedEmail.parse(JSON.parse(m.raw_body));
    const from = sender(e);
    return {
      // The sender's name and address stay here; only the subject and body go to the AI.
      input: {
        channel: "email",
        subject: e.subject?.trim() || null,
        message: emailBody(e).slice(0, MAX_BODY_CHARS) || "(empty email)",
        attachment: null, // filled in by the worker once the files are stored and read
      },
      given: { name: from.name, email: from.email, phone: null },
      refs: threadRefs(e),
      email: { id: e.id, attachments: e.attachments },
    };
  }
  throw new Error(`No reader for ${m.source} messages`);
}

/** Req1-R5: point a reply at the latest saved email it answers. Runs once per message. */
async function linkThread(db: Db, messageId: string, refs: string[]) {
  if (!refs.length) return;
  await db.query(
    `update messages set reply_to_id = (
         select p.id from messages p
          where p.source = 'email' and p.external_id = any($2::text[]) and p.id <> $1
          order by array_position($2::text[], p.external_id), p.received_at desc
          limit 1)
      where id = $1 and reply_to_id is null`,
    [messageId, refs],
  );
}

/** Req1-R4: tie the message to its customer once; retries reuse the first answer. */
async function tieCustomer(db: Db, messageId: string, m: StoredMessage, given: Prepared["given"]) {
  if (m.customer_match) return { customerId: m.customer_id, match: m.customer_match };
  const r = await matchCustomer(db, given);
  await db.query(`update messages set customer_id = $2, customer_match = $3 where id = $1`, [messageId, r.customerId, r.match]);
  return r;
}

async function saveLabel(db: Db, messageId: string, d: Decision, given: Prepared["given"], selfTest = false) {
  // Ops-R3: a self-test is labeled like any message but never reviewed or sent on.
  const needsReview = !selfTest && (d.review.length > 0 || shadowMode());
  await db.query(
    `insert into labels (message_id, type, urgency, reason, safety, review, ai_type, ai_urgency,
       contact_name, contact_email, contact_phone, contact_address, problem, prompt_version, model, error, needs_review)
     values ($1, $2, $3, $4, $5::text::jsonb, $6::text[], $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
    [
      messageId, d.type, d.urgency, d.reason, JSON.stringify(d.safety), d.review,
      d.ai?.type ?? null, d.ai?.urgency ?? null,
      given.name ?? d.contact.name, given.email, given.phone ?? d.contact.phone, d.contact.address, d.contact.problem,
      d.promptVersion, d.model, d.error ?? null,
      needsReview,
    ],
  );
  // Req5, Req6-R2: an urgent label goes to Slack now (posted unreviewed only if a safety rule
  // fired). The CRM is written once nobody needs to look, or after the review decision.
  if (selfTest) return;
  const targets: ("crm" | "slack")[] = [];
  if (d.urgency === "Urgent") targets.push("slack");
  if (!needsReview) targets.push("crm");
  await queueDeliveries(db, messageId, targets);
}

interface Claimed {
  id: string;
  message_id: string;
  attempts: number;
}

async function claim(db: Db, messageId?: string): Promise<Claimed | null> {
  const rows = await db.query<Claimed>(
    `update jobs set status = 'running', attempts = attempts + 1, locked_at = now()
      where id = (
        select id from jobs
         where kind = 'process'
           and ($1::uuid is null or message_id = $1::uuid)
           and ((status = 'queued' and run_after <= now())
             or (status = 'running' and locked_at < now() - interval '${STALE_RUNNING}'))
         order by run_after
         limit 1
         for update skip locked)
      returning id, message_id, attempts`,
    [messageId ?? null],
  );
  return rows[0] ?? null;
}

const finish = (db: Db, id: string, status: "done" | "set_aside", error: string | null = null) =>
  db.query(`update jobs set status = $2, last_error = $3, locked_at = null where id = $1`, [id, status, error]);

/** Waits 1 minute after the first failed try and 2 after the second (doubling each time). */
const retry = (db: Db, id: string, attempts: number, error: string) =>
  db.query(
    `update jobs set status = 'queued', last_error = $2, locked_at = null,
            run_after = now() + make_interval(mins => $3) where id = $1`,
    [id, error, 2 ** (attempts - 1)],
  );

export type JobOutcome = "labeled" | "retrying" | "set_aside";

async function runOne(db: Db, provider: LabelProvider | null, inbox: EmailInbox | null, reader: TextReader | null, job: Claimed): Promise<JobOutcome> {
  const [m] = await db.query<StoredMessage>(
    `select source, raw_body, customer_id, customer_match from messages where id = $1`, [job.message_id]);
  let prepared: Prepared;
  try {
    prepared = prepare(m);
  } catch (e) {
    await finish(db, job.id, "set_aside", `Can't read message: ${e instanceof Error ? e.message : e}`);
    return "set_aside";
  }

  // Ops-R3: a self-test is tied to no customer, so it stays out of the CRM and everyone's history.
  const selfTest = m.source === "selftest";
  await linkThread(db, job.message_id, prepared.refs);
  const customer: { customerId: string | null; match: string | null } = selfTest ? { customerId: null, match: null } : await tieCustomer(db, job.message_id, m, prepared.given);
  const history = customer.customerId ? await customerHistory(db, customer.customerId, job.message_id) : [];
  // Req1-R8: past the hourly limit the AI isn't called (it protects the AI bill); the safety
  // rules still label the message, so an emergency in a flood is still urgent.
  const flooding = customer.customerId ? await isFlooding(db, customer.customerId, job.message_id) : false;
  const ai = flooding ? null : provider;

  let attachment = prepared.input.attachment;
  let unreadable = false;
  if (prepared.email?.attachments.length) {
    const download = inbox ? (id: string, a: string) => inbox.download(id, a) : null;
    await storeAttachments(db, job.message_id, prepared.email.id, prepared.email.attachments, download, flooding ? null : reader);
    const files = await storedAttachments(db, job.message_id);
    attachment = attachmentBlock(files);
    unreadable = hasUnreadable(files);
  }

  const d = await labelMessage({ ...prepared.input, attachment, history }, ai);
  if (flooding) d.review = ["flood"];
  if (customer.match === "unclear") d.review.push("customer_unclear");
  if (unreadable) d.review.push("attachment_unreadable");
  // A phone found in the message text helps match this customer's next message.
  if (customer.customerId && !prepared.given.phone) {
    await addIdentity(db, customer.customerId, "phone", normalizePhone(d.contact.phone));
  }
  const aiFailed = ai !== null && d.review.includes("ai_unavailable");
  // Save the safety-rules label on the first failure too, so an urgent message is never held back.
  if (!aiFailed || job.attempts === 1) await saveLabel(db, job.message_id, d, prepared.given, selfTest);

  if (!aiFailed) {
    await finish(db, job.id, "done");
    return "labeled";
  }
  if (job.attempts >= MAX_ATTEMPTS) {
    await finish(db, job.id, "set_aside", d.error ?? "AI unavailable");
    return "set_aside";
  }
  await retry(db, job.id, job.attempts, d.error ?? "AI unavailable");
  return "retrying";
}

/**
 * Labels queued messages, oldest first, up to `limit`. Several workers can run at once:
 * each job is taken by one of them only. With messageId, only that message's job.
 */
export async function runJobs(
  db: Db,
  provider: LabelProvider | null,
  opts: { limit?: number; messageId?: string; inbox?: EmailInbox | null; reader?: TextReader | null } = {},
): Promise<Record<JobOutcome, number>> {
  const counts: Record<JobOutcome, number> = { labeled: 0, retrying: 0, set_aside: 0 };
  for (let i = 0; i < (opts.limit ?? 10); i++) {
    const job = await claim(db, opts.messageId);
    if (!job) break;
    try {
      counts[await runOne(db, provider, opts.inbox ?? null, opts.reader ?? null, job)]++;
    } catch (e) {
      // A database or download error mid-job: try again later, and set it aside after MAX_ATTEMPTS.
      const error = e instanceof Error ? e.message : String(e);
      if (job.attempts >= MAX_ATTEMPTS) {
        await finish(db, job.id, "set_aside", error).catch(() => {});
        counts.set_aside++;
      } else {
        await retry(db, job.id, job.attempts, error).catch(() => {});
        counts.retrying++;
      }
    }
  }
  return counts;
}
