import type { Db } from "./db-types.ts";
import type { HistoryItem } from "./prompt.ts";

/** Digits only; a US number's leading 1 is dropped so "+1 (555) 010-0109" matches "555-010-0109". */
export function normalizePhone(p: string | null | undefined): string | null {
  let d = (p ?? "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  return d.length >= 7 && d.length <= 15 ? d : null;
}

export function normalizeEmail(e: string | null | undefined): string | null {
  const t = (e ?? "").trim().toLowerCase();
  return t.includes("@") ? t : null;
}

export type CustomerMatch = "matched" | "new" | "unclear";

export interface MatchResult {
  customerId: string | null;
  match: CustomerMatch;
}

const findBy = (db: Db, kind: "phone" | "email", value: string) =>
  db.query<{ customer_id: string }>(
    `select distinct customer_id from customer_identities where kind = $1 and value = $2`,
    [kind, value],
  );

/** Records a phone or email for a customer; does nothing if it is already known. */
export async function addIdentity(db: Db, customerId: string, kind: "phone" | "email", value: string | null) {
  if (!value) return;
  await db.query(
    `insert into customer_identities (customer_id, kind, value) values ($1, $2, $3) on conflict do nothing`,
    [customerId, kind, value],
  );
}

/**
 * Req1-R4: find the customer who sent a message. Phone first, then email. One match ties
 * the message to that customer; several (a shared email address, say) is unclear and
 * waits for a person; none creates a new customer. Customers are never merged.
 */
export async function matchCustomer(
  db: Db,
  who: { name: string | null; phone: string | null; email: string | null },
): Promise<MatchResult> {
  const phone = normalizePhone(who.phone);
  const email = normalizeEmail(who.email);
  if (!phone && !email) return { customerId: null, match: "unclear" };

  for (const [kind, value] of [["phone", phone], ["email", email]] as const) {
    if (!value) continue;
    const found = await findBy(db, kind, value);
    if (found.length > 1) return { customerId: null, match: "unclear" };
    if (found.length === 1) {
      const id = found[0].customer_id;
      // Remember the other identifier too, so the next message matches either way.
      // An email can be shared, so it is added even if another customer has it.
      await addIdentity(db, id, "phone", phone);
      await addIdentity(db, id, "email", email);
      return { customerId: id, match: "matched" };
    }
  }

  const [c] = await db.query<{ id: string }>(`insert into customers (name) values ($1) returning id`, [who.name]);
  await addIdentity(db, c.id, "phone", phone);
  await addIdentity(db, c.id, "email", email);
  return { customerId: c.id, match: "new" };
}

/**
 * Req1-R6: the customer's messages from the 12 months before this one, newest first, with
 * their labels. Names, phones and addresses are left out: labeling doesn't need them.
 */
export async function customerHistory(db: Db, customerId: string, exceptMessageId: string, limit = 20): Promise<HistoryItem[]> {
  const rows = await db.query<{ received_at: Date; source: string; type: string | null; urgency: string | null; problem: string | null }>(
    `select m.received_at, m.source, l.type, l.urgency, l.problem
       from messages m
       left join lateral (
         select type, urgency, problem from labels where message_id = m.id order by created_at desc, id desc limit 1
       ) l on true
      cross join (select received_at as at from messages where id = $2) this
      where m.customer_id = $1 and m.id <> $2
        and m.received_at <= this.at and m.received_at > this.at - interval '12 months'
      order by m.received_at desc
      limit $3`,
    [customerId, exceptMessageId, limit],
  );
  return rows.map((r) => ({
    receivedAt: new Date(r.received_at), channel: r.source, type: r.type, urgency: r.urgency, problem: r.problem,
  }));
}
