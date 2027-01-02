import type { Db } from "./db-types";

export interface IncomingMessage {
  source: "form" | "email" | "selftest";
  externalId: string;
  rawBody: string;
  contentType: string | null;
}

export interface SaveResult {
  id: string;
  duplicate: boolean;
}

/**
 * Save a message exactly as it arrived and queue it for processing.
 * One SQL statement, so the message and its job are saved together or not at
 * all. A message whose (source, external_id) is already saved is ignored.
 */
export async function saveAndQueue(db: Db, m: IncomingMessage): Promise<SaveResult> {
  const inserted = await db.query<{ id: string }>(
    `with ins as (
       insert into messages (source, external_id, raw_body, content_type)
       values ($1, $2, $3, $4)
       on conflict (source, external_id) do nothing
       returning id
     ), job as (
       insert into jobs (message_id) select id from ins
     )
     select id from ins`,
    [m.source, m.externalId, m.rawBody, m.contentType],
  );
  if (inserted.length) return { id: inserted[0].id, duplicate: false };

  const existing = await db.query<{ id: string }>(
    `select id from messages where source = $1 and external_id = $2`,
    [m.source, m.externalId],
  );
  return { id: existing[0].id, duplicate: true };
}

export interface MessageRow {
  id: string;
  source: string;
  raw_body: string;
  received_at: Date;
  job_status: string | null;
  type: string | null;
  urgency: string | null;
  reason: string | null;
  review: string[] | null;
  contact_name: string | null;
  problem: string | null;
  prompt_version: string | null;
  model: string | null;
  customer_id: string | null;
  customer_match: string | null;
  reply_to_id: string | null;
}

export async function recentMessages(db: Db, limit = 50): Promise<MessageRow[]> {
  return db.query<MessageRow>(
    `select m.id, m.source, m.raw_body, m.received_at, j.status as job_status,
            m.customer_id, m.customer_match, m.reply_to_id,
            l.type, l.urgency, l.reason, l.review, l.contact_name, l.problem, l.prompt_version, l.model
       from messages m
       left join jobs j on j.message_id = m.id and j.kind = 'process'
       left join lateral (
         select * from labels where message_id = m.id order by created_at desc, id desc limit 1
       ) l on true
      where m.source <> 'selftest'
      order by m.received_at desc
      limit $1`,
    [limit],
  );
}
