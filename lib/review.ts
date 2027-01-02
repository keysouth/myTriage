import type { Db } from "./db-types.ts";
import { queueDeliveries } from "./deliveries.ts";
import { TYPES, URGENCIES, type MessageType, type Urgency } from "./labels.ts";

/** Req6-R5: during the trial every message goes to review. Off only after the test scores pass. */
export const shadowMode = () => process.env.SHADOW_MODE !== "off";

/** Plain words for each reason an item is in the queue (Req6-R1). */
export const REASON_TEXT: Record<string, string> = {
  other: "The AI chose Other: nobody owns it",
  disagrees_with_safety_rules: "The AI disagrees with the safety rules",
  invalid_result: "The AI returned an invalid result",
  ai_unavailable: "The AI was unavailable: labeled by the safety rules only",
  customer_unclear: "Unclear customer match: several customers fit",
  attachment_unreadable: "An attachment couldn't be read",
  set_aside: "Processing failed and the message was set aside",
  flood: "Past the hourly limit for one sender: held without the AI",
  crm_conflict: "The message's details differ from the CRM: choose which to keep",
  crm_unclear: "Several CRM contacts match: pick the right one",
  shadow_mode: "Shadow mode: every message is reviewed",
};

// The latest label of each message.
const LATEST = `select distinct on (message_id) * from labels order by message_id, created_at desc, id desc`;

export interface QueueItem {
  id: string;
  received_at: Date;
  source: string;
  label_id: string | null;
  type: MessageType | null;
  urgency: Urgency | null;
  reason: string | null;
  review: string[];
  problem: string | null;
  contact_name: string | null;
  job_status: string;
  last_error: string | null;
}

/**
 * Req6-R1, Req6-R3: everything that waits for a person, urgent first, then oldest.
 * An item leaves the queue once someone decides on its latest label.
 */
export async function reviewQueue(db: Db): Promise<QueueItem[]> {
  const rows = await db.query<QueueItem & { needs_review: boolean | null; undecided: boolean; crm_conflict: boolean; crm_unclear: boolean }>(
    `with latest as (${LATEST})
     select m.id, m.received_at, m.source, l.id::text as label_id, l.type, l.urgency, l.reason,
            coalesce(l.review, '{}') as review, l.problem, l.contact_name, l.needs_review,
            f.undecided, f.crm_conflict, f.crm_unclear,
            j.status as job_status, j.last_error
       from messages m
       join jobs j on j.message_id = m.id and j.kind = 'process'
       left join latest l on l.message_id = m.id
      cross join lateral (select
          not exists (select 1 from decisions d where d.message_id = m.id and (l.id is null or d.label_id = l.id)) as undecided,
          exists (select 1 from crm_conflicts k where k.message_id = m.id and k.resolution is null) as crm_conflict,
          exists (select 1 from deliveries dv where dv.message_id = m.id and dv.status = 'held') as crm_unclear) f
      where m.source <> 'selftest' and (((l.needs_review or j.status = 'set_aside') and f.undecided) or f.crm_conflict or f.crm_unclear)
      order by (l.urgency = 'Urgent') desc nulls last, m.received_at asc`,
  );
  return rows.map(({ needs_review, undecided, crm_conflict, crm_unclear, ...r }) => {
    const reasons: string[] = [];
    if (undecided) {
      reasons.push(...r.review);
      if (r.job_status === "set_aside") reasons.push("set_aside");
      if (!reasons.length && needs_review) reasons.push("shadow_mode");
    }
    if (crm_conflict) reasons.push("crm_conflict");
    if (crm_unclear) reasons.push("crm_unclear");
    return { ...r, review: reasons };
  });
}

export async function queueCount(db: Db): Promise<number> {
  return (await reviewQueue(db)).length;
}

export interface LogEntry {
  id: string;
  created_at: Date;
  message_id: string;
  action: "approve" | "correct";
  type: MessageType | null;
  urgency: Urgency;
  note: string | null;
  staff: string;
  ai_type: MessageType | null;
  ai_urgency: Urgency | null;
  label_type: MessageType | null;
  label_urgency: Urgency | null;
  prompt_version: string | null;
  contact_name: string | null;
  problem: string | null;
}

/** Req7-R6: every decision with the AI's label next to it, newest first. */
export function decisionLog(db: Db, limit = 200): Promise<LogEntry[]> {
  return db.query<LogEntry>(
    `select d.id::text, d.created_at, d.message_id, d.action, d.type, d.urgency, d.note,
            coalesce(s.name, s.email) as staff,
            l.ai_type, l.ai_urgency, l.type as label_type, l.urgency as label_urgency, l.prompt_version,
            l.contact_name, l.problem
       from decisions d
       join staff s on s.id = d.staff_id
       left join labels l on l.id = d.label_id
      order by d.created_at desc, d.id desc
      limit $1`,
    [limit],
  );
}

export interface DecisionInput {
  messageId: string;
  staffId: string;
  action: "approve" | "correct";
  type: string | null;
  urgency: string;
  note: string | null;
}

/**
 * Req6-R4, Req7-R4: records an approval or a correction against the message's latest
 * label. Approving keeps the label's type and urgency; correcting sets new ones.
 */
export async function decide(db: Db, d: DecisionInput): Promise<void> {
  const [l] = await db.query<{ id: string; type: string | null; urgency: string }>(
    `${LATEST.replace("from labels", "from labels where message_id = $1")}`, [d.messageId]);
  const [m] = await db.query(`select 1 from messages where id = $1`, [d.messageId]);
  if (!m) throw new Error("No such message");

  let type = d.type || null;
  let urgency = d.urgency;
  if (d.action === "approve") {
    if (!l || !l.type) throw new Error("There is no complete label to approve: pick a type and urgency instead");
    type = l.type;
    urgency = l.urgency;
  }
  if (!type || !(TYPES as readonly string[]).includes(type)) throw new Error("Pick a type");
  if (!(URGENCIES as readonly string[]).includes(urgency)) throw new Error("Pick an urgency");

  await db.query(
    `insert into decisions (message_id, label_id, action, type, urgency, note, staff_id)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [d.messageId, l?.id ?? null, d.action, type, urgency, d.note?.trim().slice(0, 1000) || null, d.staffId],
  );
  // Req6-R4, Req7-R5: the decision sends the message on, or updates what was already sent.
  await queueDeliveries(db, d.messageId, ["slack", "crm"]);
}

export interface EarlierWaiting {
  id: string;
  received_at: Date;
  type: string | null;
  urgency: string;
  problem: string | null;
  /** A safety rule fired: starts unticked, so an emergency is never closed without a look. */
  safety: boolean;
}

/**
 * The same customer's earlier messages still waiting for a decision (decision 2027-01-01):
 * deciding a later message can close them too, each approved with its own label.
 * A message with no type yet can't be approved as it stands, so it isn't offered.
 */
export async function earlierWaiting(db: Db, messageId: string): Promise<EarlierWaiting[]> {
  return db.query<EarlierWaiting>(
    `with latest as (${LATEST})
     select m.id, m.received_at, l.type, l.urgency, l.problem, jsonb_array_length(coalesce(l.safety, '[]'::jsonb)) > 0 as safety
       from messages this
       join messages m on m.customer_id = this.customer_id and m.id <> this.id and m.received_at < this.received_at
       join latest l on l.message_id = m.id
       join jobs j on j.message_id = m.id and j.kind = 'process'
      where this.id = $1 and l.type is not null
        and (l.needs_review or j.status = 'set_aside')
        and not exists (select 1 from decisions d where d.message_id = m.id and d.label_id = l.id)
      order by m.received_at`, [messageId]);
}

/**
 * Approves the ticked earlier messages, each with its own label, logged as closed with the
 * later one. Only messages earlierWaiting still offers are closed, so a stale or forged
 * form can't close anything else. Returns the ids it closed.
 */
export async function closeEarlier(db: Db, d: { messageId: string; ids: string[]; staffId: string }): Promise<string[]> {
  const offered = new Set((await earlierWaiting(db, d.messageId)).map((e) => e.id));
  const closed: string[] = [];
  for (const id of d.ids) {
    if (!offered.has(id)) continue;
    await decide(db, { messageId: id, staffId: d.staffId, action: "approve", type: null, urgency: "", note: `Closed with message #${d.messageId.slice(0, 8)}` });
    closed.push(id);
  }
  return closed;
}

/** The label that counts: the latest decision if there is one, otherwise the latest label. */
export async function finalLabel(db: Db, messageId: string): Promise<{ type: string | null; urgency: string; decided: boolean } | null> {
  const [d] = await db.query<{ type: string | null; urgency: string }>(
    `select type, urgency from decisions where message_id = $1 order by created_at desc, id desc limit 1`, [messageId]);
  if (d) return { ...d, decided: true };
  const [l] = await db.query<{ type: string | null; urgency: string }>(
    `select type, urgency from labels where message_id = $1 order by created_at desc, id desc limit 1`, [messageId]);
  return l ? { ...l, decided: false } : null;
}

export interface MessageDetail {
  message: { id: string; source: string; raw_body: string; received_at: Date; customer_id: string | null; customer_match: string | null; reply_to_id: string | null };
  job: { status: string; attempts: number; last_error: string | null } | null;
  labels: Array<{ id: string; created_at: Date; type: string | null; urgency: string; reason: string; review: string[]; safety: { rule: string; matched: string }[]; ai_type: string | null; ai_urgency: string | null;
    contact_name: string | null; contact_email: string | null; contact_phone: string | null; contact_address: string | null; problem: string | null;
    prompt_version: string; model: string | null; error: string | null }>;
  attachments: Array<{ id: string; filename: string | null; content_type: string; size: number | null; read_status: string; read_by: string | null; text: string | null; stored: boolean }>;
  decisions: Array<{ id: string; created_at: Date; action: string; type: string | null; urgency: string; note: string | null; staff: string }>;
  replies: Array<{ id: string; received_at: Date }>;
  customerMessages: Array<{ id: string; received_at: Date; source: string; type: string | null; urgency: string | null; problem: string | null }>;
}

/** Req7-R3: everything behind a label, for the detail view. */
export async function messageDetail(db: Db, id: string): Promise<MessageDetail | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [message] = await db.query<MessageDetail["message"]>(
    `select id, source, raw_body, received_at, customer_id, customer_match, reply_to_id from messages where id = $1`, [id]);
  if (!message) return null;
  const [job] = await db.query<NonNullable<MessageDetail["job"]>>(
    `select status, attempts, last_error from jobs where message_id = $1 and kind = 'process'`, [id]);
  const labels = await db.query<MessageDetail["labels"][number]>(
    `select id::text, created_at, type, urgency, reason, review, safety, ai_type, ai_urgency, contact_name, contact_email, contact_phone,
            contact_address, problem, prompt_version, model, error
       from labels where message_id = $1 order by created_at desc, id desc`, [id]);
  const attachments = await db.query<MessageDetail["attachments"][number]>(
    `select id, filename, content_type, size, read_status, read_by, text, content is not null as stored
       from attachments where message_id = $1 order by created_at, filename`, [id]);
  const decisions = await db.query<MessageDetail["decisions"][number]>(
    `select d.id::text, d.created_at, d.action, d.type, d.urgency, d.note, coalesce(s.name, s.email) as staff
       from decisions d join staff s on s.id = d.staff_id where d.message_id = $1 order by d.created_at desc, d.id desc`, [id]);
  const replies = await db.query<MessageDetail["replies"][number]>(
    `select id, received_at from messages where reply_to_id = $1 order by received_at`, [id]);
  const customerMessages = message.customer_id ? await db.query<MessageDetail["customerMessages"][number]>(
    `select m.id, m.received_at, m.source, l.type, l.urgency, l.problem
       from messages m
       left join lateral (select type, urgency, problem from labels where message_id = m.id order by created_at desc, id desc limit 1) l on true
      where m.customer_id = $1 and m.id <> $2 and m.received_at > now() - interval '12 months'
      order by m.received_at desc limit 20`, [message.customer_id, id]) : [];
  return { message, job: job ?? null, labels, attachments, decisions, replies, customerMessages };
}
