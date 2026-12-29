import type { LabelProvider } from "./ai/provider.ts";
import type { Db } from "./db-types.ts";
import { formSubmission } from "./form.ts";
import { labelMessage, type Decision } from "./labeler.ts";
import type { LabelInput } from "./prompt.ts";

export const MAX_ATTEMPTS = 5;
/** A job left 'running' this long is assumed lost (crash, timeout) and taken again. */
const STALE_RUNNING = "5 minutes";

interface StoredMessage {
  source: string;
  raw_body: string;
}

interface Prepared {
  input: Omit<LabelInput, "safetyRules">;
  /** Contact details the sender typed into fields; these win over what the AI finds. */
  given: { name: string | null; email: string | null; phone: string | null };
}

/** Turns a saved message back into what the labeler needs. Throws if it can't. */
export function prepare(m: StoredMessage): Prepared {
  if (m.source === "form") {
    const f = formSubmission.parse(JSON.parse(m.raw_body));
    return {
      // Only the message text goes to the AI; the form's name, email and phone stay here.
      input: { channel: "form", subject: null, message: f.message, attachment: null },
      given: { name: f.name, email: f.email || null, phone: f.phone || null },
    };
  }
  throw new Error(`No reader for ${m.source} messages yet`);
}

async function saveLabel(db: Db, messageId: string, d: Decision, given: Prepared["given"]) {
  await db.query(
    `insert into labels (message_id, type, urgency, reason, safety, review, ai_type, ai_urgency,
       contact_name, contact_email, contact_phone, contact_address, problem, prompt_version, model, error)
     values ($1, $2, $3, $4, $5::jsonb, $6::text[], $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
    [
      messageId, d.type, d.urgency, d.reason, JSON.stringify(d.safety), d.review,
      d.ai?.type ?? null, d.ai?.urgency ?? null,
      given.name ?? d.contact.name, given.email, given.phone ?? d.contact.phone, d.contact.address, d.contact.problem,
      d.promptVersion, d.model, d.error ?? null,
    ],
  );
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

/** Waits 1, 2, 4, 8 minutes between attempts. */
const retry = (db: Db, id: string, attempts: number, error: string) =>
  db.query(
    `update jobs set status = 'queued', last_error = $2, locked_at = null,
            run_after = now() + make_interval(mins => $3) where id = $1`,
    [id, error, 2 ** (attempts - 1)],
  );

export type JobOutcome = "labeled" | "retrying" | "set_aside";

async function runOne(db: Db, provider: LabelProvider | null, job: Claimed): Promise<JobOutcome> {
  const [m] = await db.query<StoredMessage>(`select source, raw_body from messages where id = $1`, [job.message_id]);
  let prepared: Prepared;
  try {
    prepared = prepare(m);
  } catch (e) {
    await finish(db, job.id, "set_aside", `Can't read message: ${e instanceof Error ? e.message : e}`);
    return "set_aside";
  }

  const d = await labelMessage(prepared.input, provider);
  const aiFailed = provider !== null && d.review.includes("ai_unavailable");
  // Save the safety-rules label on the first failure too, so an urgent message is never held back.
  if (!aiFailed || job.attempts === 1) await saveLabel(db, job.message_id, d, prepared.given);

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
  opts: { limit?: number; messageId?: string } = {},
): Promise<Record<JobOutcome, number>> {
  const counts: Record<JobOutcome, number> = { labeled: 0, retrying: 0, set_aside: 0 };
  for (let i = 0; i < (opts.limit ?? 10); i++) {
    const job = await claim(db, opts.messageId);
    if (!job) break;
    try {
      counts[await runOne(db, provider, job)]++;
    } catch (e) {
      // A database error mid-job: put it back for a later run.
      await retry(db, job.id, job.attempts, e instanceof Error ? e.message : String(e)).catch(() => {});
      counts.retrying++;
    }
  }
  return counts;
}
