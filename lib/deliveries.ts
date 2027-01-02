// Sends each labeled message on to the CRM (Req4) and Slack (Req5), once each.
//
// Each step reads the message's current state (latest label, latest decision) and brings
// the outside system up to date with it, so the same step handles the first send, a
// retry and a correction (Req7-R5). What was sent is recorded in `deliveries`; its
// remote_id is why a retry updates instead of sending twice (Req4-R5, Req5-R4).
//
// One gap: if the process dies between the CRM or Slack call and saving remote_id, the
// next run sends again. The window is a few milliseconds.
import { checkAlerts, SLACK_TRIES_BEFORE_EMAIL } from "./alerts.ts";
import { compareFields, crmFromEnv, type ContactFields, type Crm, type CrmContact } from "./crm.ts";
import type { Db } from "./db-types.ts";
import { alertMailer, type Mailer } from "./mailer.ts";
import type { SafetyHit } from "./safety.ts";
import { chatFromEnv, renderPost, townOf, type Chat } from "./slack.ts";

export type Target = "crm" | "slack";

export interface Connectors {
  crm: Crm | null;
  /** alertsChannel: #triage-alerts, for system alerts only (decision 2026-12-28). */
  slack: { chat: Chat; urgentChannel: string; alertsChannel?: string | null } | null;
  /** Email, for alerts when Slack is down (Req5-R5). */
  mail?: Mailer | null;
  appUrl: string;
}

export function connectorsFromEnv(): Connectors {
  return {
    crm: crmFromEnv(), slack: chatFromEnv(), mail: alertMailer(),
    appUrl: (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, ""),
  };
}

/**
 * Sends a message on right away, retrying a failed Slack post twice within the same run
 * (Req5-R1: on #urgent within two minutes), then sends any alerts due: an urgent post
 * Slack still refuses is emailed to the office manager (Req5-R5).
 */
export async function deliverSoon(db: Db, c: Connectors, messageId: string, waitsMs = [10_000, 20_000]) {
  await runDeliveries(db, c, { messageId });
  for (const ms of waitsMs) {
    const [d] = await db.query<{ status: string; last_error: string | null; attempts: number }>(
      `select status, last_error, attempts from deliveries where message_id = $1 and target = 'slack'`, [messageId]);
    if (!d || d.status !== "queued" || !d.last_error || d.attempts >= SLACK_TRIES_BEFORE_EMAIL) break;
    await new Promise((r) => setTimeout(r, ms));
    await db.query(`update deliveries set run_after = now() where message_id = $1 and target = 'slack' and status = 'queued'`, [messageId]);
    await runDeliveries(db, c, { messageId });
  }
  await checkAlerts(db, c);
}

/** Marks a message as needing to be sent (again) to these places. */
export async function queueDeliveries(db: Db, messageId: string, targets: Target[]) {
  for (const t of targets) {
    await db.query(
      `insert into deliveries (message_id, target) values ($1, $2)
       on conflict (message_id, target) do update
         set status = 'queued', attempts = 0, run_after = now(), version = deliveries.version + 1,
             hold_reason = null, last_error = null, first_failed_at = null, updated_at = now()`,
      [messageId, t],
    );
  }
}

interface State {
  messageId: string;
  receivedAt: Date;
  source: string;
  customerId: string | null;
  crmId: string | null;
  label: {
    type: string | null; urgency: string; reason: string; safety: SafetyHit[]; needs_review: boolean;
    contact_name: string | null; contact_email: string | null; contact_phone: string | null; contact_address: string | null; problem: string | null;
  } | null;
  decision: { action: "approve" | "correct"; type: string | null; urgency: string; staff: string; note: string | null; created_at: Date } | null;
}

async function loadState(db: Db, messageId: string): Promise<State> {
  const [m] = await db.query<{ received_at: Date; source: string; customer_id: string | null; crm_id: string | null }>(
    `select m.received_at, m.source, m.customer_id, c.crm_id
       from messages m left join customers c on c.id = m.customer_id where m.id = $1`, [messageId]);
  const [label] = await db.query<NonNullable<State["label"]>>(
    `select type, urgency, reason, safety, needs_review, contact_name, contact_email, contact_phone, contact_address, problem
       from labels where message_id = $1 order by created_at desc, id desc limit 1`, [messageId]);
  const [decision] = await db.query<NonNullable<State["decision"]>>(
    `select d.action, d.type, d.urgency, coalesce(s.name, s.email) as staff, d.note, d.created_at
       from decisions d join staff s on s.id = d.staff_id
      where d.message_id = $1 order by d.created_at desc, d.id desc limit 1`, [messageId]);
  return {
    messageId, receivedAt: new Date(m.received_at), source: m.source, customerId: m.customer_id, crmId: m.crm_id,
    label: label ?? null, decision: decision ?? null,
  };
}

const reviewed = (s: State) => Boolean(s.decision) || (s.label !== null && !s.label.needs_review);
const final = (s: State) => (s.decision ?? s.label)!;

interface StepResult {
  status: "done" | "held" | "skipped";
  holdReason?: "crm_unclear";
  detail?: unknown;
  note?: string;
}
interface Row { id: string; message_id: string; target: Target; version: number; attempts: number; remote_id: string | null; sent: Record<string, unknown> | null }

const saveSent = (db: Db, id: string, remoteId: string, sent: unknown) =>
  db.query(`update deliveries set remote_id = $2, sent = $3::text::jsonb, updated_at = now() where id = $1`, [id, remoteId, JSON.stringify(sent)]);

/**
 * Req5-R1, Req6-R2, Req7-R5: an urgent message is posted to #urgent once it is reviewed,
 * or at once if a safety rule fired (marked unreviewed). Later changes edit that post.
 */
async function slackStep(db: Db, c: Connectors, row: Row, s: State): Promise<StepResult> {
  if (!s.label) return { status: "done" };
  const f = final(s);
  const shouldPost = f.urgency === "Urgent" && (reviewed(s) || s.label.safety.length > 0);
  if (!row.remote_id && !shouldPost) return { status: "done" };
  if (!c.slack) return { status: "skipped", note: "Slack is not set up" };

  const text = renderPost({
    type: f.type, urgency: f.urgency, reason: whyLine(s),
    name: s.label.contact_name, town: townOf(s.label.contact_address),
    link: `${c.appUrl}/messages/${s.messageId}`,
    review: s.decision ? { by: s.decision.staff, action: s.decision.action } : null,
    safetyRules: s.label.safety.map((h) => h.rule),
    auto: !s.label.needs_review,
  });
  if (!row.remote_id) {
    const p = await c.slack.chat.post(c.slack.urgentChannel, text);
    await saveSent(db, row.id, `${p.channel}:${p.ts}`, { text });
  } else if (row.sent?.text !== text) {
    const [channel, ts] = row.remote_id.split(":");
    await c.slack.chat.update(channel, ts, text);
    await saveSent(db, row.id, row.remote_id, { text });
  }
  return { status: "done" };
}

const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The "why" line for a post or note. After a correction the AI's reason argues for the
 * label staff rejected, so it is replaced by what was changed (and the staff note, if any).
 */
export function whyLine(s: State): string {
  const l = s.label!;
  const d = s.decision;
  if (!d || d.action !== "correct") return l.reason;
  const was = `${l.type ?? "Unlabeled"} · ${l.urgency}`;
  return `Corrected by ${d.staff} from ${was}.` + (d.note ? ` Note: ${d.note}` : "");
}

/** Req4-R2: the note on the contact's timeline. */
export function noteBody(s: State, appUrl: string): string {
  const f = final(s);
  const l = s.label!;
  const lines = [
    `<strong>myTriage: ${escHtml(f.type ?? "Unlabeled")}, ${escHtml(f.urgency)}</strong>`,
    `${s.decision?.action === "correct" ? "" : "Reason: "}${escHtml(whyLine(s))}`,
    l.problem ? `Summary: ${escHtml(l.problem)}` : "",
    `Received by ${s.source} on ${s.receivedAt.toISOString().slice(0, 16).replace("T", " ")} UTC`,
    s.decision
      ? `${s.decision.action === "correct" ? "Corrected" : "Approved"} by ${escHtml(s.decision.staff)}`
      : "Labeled automatically",
    `<a href="${appUrl}/messages/${s.messageId}">Open in myTriage</a>`,
  ];
  return lines.filter(Boolean).join("<br>");
}

/**
 * Req4-R1 to R5: find the contact (saved ID, then phone, then email), create it if there is
 * none, fill empty fields, record conflicts, and add or update this message's note.
 */
async function crmStep(db: Db, c: Connectors, row: Row, s: State): Promise<StepResult> {
  if (!s.label) return { status: "done" };
  if (!reviewed(s)) return { status: "skipped", note: "Waiting for review" };
  if (!c.crm) return { status: "skipped", note: "The CRM is not set up" };
  if (!s.customerId) return { status: "skipped", note: "Unclear customer: nothing written (Req4-R4)" };

  const l = s.label;
  const fields: ContactFields = { name: l.contact_name, email: l.contact_email, phone: l.contact_phone, address: l.contact_address };
  let contact: CrmContact | null = s.crmId ? await c.crm.getContact(s.crmId) : null;
  let created = false;
  if (!contact) {
    const found = await c.crm.findContacts({ phone: l.contact_phone, email: l.contact_email });
    if (found.length > 1) {
      return { status: "held", holdReason: "crm_unclear", detail: { matches: found } };
    }
    if (found.length === 1) contact = found[0];
    else {
      contact = await c.crm.createContact(fields);
      created = true;
    }
    await db.query(`update customers set crm_id = $2 where id = $1`, [s.customerId, contact.id]);
  }

  if (!created) {
    const { fill, conflicts } = compareFields(contact, fields);
    if (Object.keys(fill).length) await c.crm.updateContact(contact.id, fill);
    for (const k of conflicts) {
      await db.query(
        `insert into crm_conflicts (message_id, crm_id, field, crm_value, message_value)
         values ($1, $2, $3, $4, $5) on conflict (message_id, field) do nothing`,
        [s.messageId, contact.id, k.field, k.crmValue, k.messageValue],
      );
    }
  }

  const body = noteBody(s, c.appUrl);
  if (!row.remote_id) {
    const noteId = await c.crm.createNote(contact.id, body, s.receivedAt);
    await saveSent(db, row.id, noteId, { body, contact: contact.id });
  } else if (row.sent?.body !== body) {
    await c.crm.updateNote(row.remote_id, body);
    await saveSent(db, row.id, row.remote_id, { ...row.sent, body });
  }
  return { status: "done" };
}

/** Longest wait between tries of a failing delivery. The CRM may be down for a day (Req4-R6). */
const MAX_WAIT_MINUTES = 60;

async function claim(db: Db, messageId?: string): Promise<Row | null> {
  const rows = await db.query<Row>(
    `update deliveries set status = 'running', attempts = attempts + 1, locked_at = now(), updated_at = now()
      where id = (
        select id from deliveries
         where ($1::uuid is null or message_id = $1::uuid)
           and ((status = 'queued' and run_after <= now())
             or (status = 'running' and locked_at < now() - interval '5 minutes'))
         order by (target = 'slack') desc, run_after
         limit 1
         for update skip locked)
      returning id::text, message_id, target, version, attempts, remote_id, sent`,
    [messageId ?? null],
  );
  return rows[0] ?? null;
}

export type DeliveryOutcome = "done" | "held" | "skipped" | "retrying";

/**
 * Runs waiting deliveries, Slack first so an urgent post never waits behind the CRM.
 * A failure in one place doesn't stop the other (Req4-R6).
 */
export async function runDeliveries(
  db: Db, c: Connectors, opts: { limit?: number; messageId?: string } = {},
): Promise<Record<DeliveryOutcome, number>> {
  const counts: Record<DeliveryOutcome, number> = { done: 0, held: 0, skipped: 0, retrying: 0 };
  for (let i = 0; i < (opts.limit ?? 20); i++) {
    const row = await claim(db, opts.messageId);
    if (!row) break;
    try {
      const s = await loadState(db, row.message_id);
      const r = await (row.target === "slack" ? slackStep : crmStep)(db, c, row, s);
      // If the message was queued again while this ran, leave it queued for another pass.
      await db.query(
        `update deliveries set status = case when version = $2 then $3 else 'queued' end,
                hold_reason = $4, detail = $5::text::jsonb, last_error = $6, first_failed_at = null,
                locked_at = null, updated_at = now()
          where id = $1`,
        [row.id, row.version, r.status, r.holdReason ?? null, r.detail === undefined ? null : JSON.stringify(r.detail), r.note ?? null],
      );
      counts[r.status]++;
    } catch (e) {
      const error = (e instanceof Error ? e.message : String(e)).slice(0, 500);
      await db.query(
        `update deliveries set status = 'queued', last_error = $2, locked_at = null, updated_at = now(),
                first_failed_at = coalesce(first_failed_at, now()),
                run_after = now() + make_interval(mins => least($3::int, ${MAX_WAIT_MINUTES}))
          where id = $1`,
        [row.id, error, 2 ** Math.min(row.attempts - 1, 10)],
      ).catch(() => {});
      counts.retrying++;
    }
  }
  return counts;
}

// --- what the manager can do about CRM problems ---

/** Req4-R3: keep the CRM's value, or write the message's value over it. */
export async function resolveConflict(
  db: Db, crm: Crm | null, conflictId: string, staffId: string, choice: "kept" | "replaced",
): Promise<void> {
  const [k] = await db.query<{ crm_id: string; field: string; message_value: string; resolution: string | null }>(
    `select crm_id, field, message_value, resolution from crm_conflicts where id = $1`, [conflictId]);
  if (!k) throw new Error("No such conflict");
  if (k.resolution) return;
  if (choice === "replaced") {
    if (!crm) throw new Error("The CRM is not set up");
    await crm.updateContact(k.crm_id, { [k.field]: k.message_value });
  }
  await db.query(
    `update crm_conflicts set resolution = $2, resolved_by = $3, resolved_at = now() where id = $1 and resolution is null`,
    [conflictId, choice, staffId],
  );
}

/** Req4-R4: after several CRM contacts matched, the manager picks the right one. */
export async function pickCrmContact(db: Db, messageId: string, contactId: string): Promise<void> {
  const [d] = await db.query<{ detail: { matches?: { id: string }[] } | null; customer_id: string | null }>(
    `select dv.detail, m.customer_id from deliveries dv join messages m on m.id = dv.message_id
      where dv.message_id = $1 and dv.target = 'crm' and dv.status = 'held'`, [messageId]);
  if (!d?.customer_id || !d.detail?.matches?.some((x) => x.id === contactId)) throw new Error("That contact isn't one of the matches");
  await db.query(`update customers set crm_id = $2 where id = $1`, [d.customer_id, contactId]);
  await queueDeliveries(db, messageId, ["crm"]);
}

export interface DeliveryView {
  target: Target; status: string; hold_reason: string | null; detail: { matches?: CrmContact[] } | null;
  remote_id: string | null; last_error: string | null; attempts: number; updated_at: Date;
}
export interface ConflictView {
  id: string; field: string; crm_value: string; message_value: string; resolution: string | null; resolved_by: string | null; resolved_at: Date | null;
}

export async function deliveryDetail(db: Db, messageId: string) {
  const deliveries = await db.query<DeliveryView>(
    `select target, status, hold_reason, detail, remote_id, last_error, attempts, updated_at
       from deliveries where message_id = $1 order by target`, [messageId]);
  const conflicts = await db.query<ConflictView>(
    `select k.id::text, k.field, k.crm_value, k.message_value, k.resolution, coalesce(s.name, s.email) as resolved_by, k.resolved_at
       from crm_conflicts k left join staff s on s.id = k.resolved_by where k.message_id = $1 order by k.id`, [messageId]);
  return { deliveries, conflicts };
}
