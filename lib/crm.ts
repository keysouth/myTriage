// All CRM code lives here (Req4 step 11): the next client may use another CRM, so the
// rest of the app only sees the Crm interface. HubSpot is the first implementation.
import { normalizeEmail, normalizePhone } from "./customers.ts";

export type CrmField = "name" | "email" | "phone" | "address";
export const CRM_FIELDS: CrmField[] = ["name", "email", "phone", "address"];

export interface CrmContact {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
}
export type ContactFields = Partial<Record<CrmField, string | null>>;

export interface Crm {
  /** Contacts with this phone, or if none, this email (Req4 step 4: phone first, then email). */
  findContacts(q: { phone: string | null; email: string | null }): Promise<CrmContact[]>;
  getContact(id: string): Promise<CrmContact | null>;
  createContact(f: ContactFields): Promise<CrmContact>;
  updateContact(id: string, f: ContactFields): Promise<void>;
  createNote(contactId: string, body: string, at: Date): Promise<string>;
  updateNote(noteId: string, body: string): Promise<void>;
}

/** A CRM call that may work if tried again later (outage, rate limit). */
export class CrmRetryable extends Error {}

const clean = (v: string | null | undefined) => (v ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/** Whether two values of a field mean the same thing. */
export function sameValue(field: CrmField, a: string, b: string): boolean {
  if (field === "phone") return normalizePhone(a) === normalizePhone(b);
  if (field === "email") return normalizeEmail(a) === normalizeEmail(b);
  const x = clean(a).replace(/[.,]/g, "");
  const y = clean(b).replace(/[.,]/g, "");
  // "Dana" and "Dana Smith" don't conflict: one is just less complete.
  if (field === "name") return x.includes(y) || y.includes(x);
  return x === y;
}

/**
 * Req4-R3: empty CRM fields are filled; a different value is a conflict and the CRM
 * keeps its own.
 */
export function compareFields(crm: CrmContact, incoming: ContactFields) {
  const fill: ContactFields = {};
  const conflicts: { field: CrmField; crmValue: string; messageValue: string }[] = [];
  for (const f of CRM_FIELDS) {
    const v = incoming[f]?.trim();
    if (!v) continue;
    const have = crm[f]?.trim();
    if (!have) fill[f] = v;
    else if (!sameValue(f, have, v)) conflicts.push({ field: f, crmValue: have, messageValue: v });
  }
  return { fill, conflicts };
}

// --- HubSpot ---

const HUBSPOT = "https://api.hubapi.com";
const PROPS = ["firstname", "lastname", "email", "phone", "address"];

function splitName(name: string) {
  const parts = name.trim().split(/\s+/);
  return parts.length === 1 ? { firstname: parts[0], lastname: "" } : { firstname: parts.slice(0, -1).join(" "), lastname: parts.at(-1)! };
}

function toProps(f: ContactFields): Record<string, string> {
  const p: Record<string, string> = {};
  if (f.name) Object.assign(p, splitName(f.name));
  if (f.email) p.email = f.email;
  if (f.phone) p.phone = f.phone;
  if (f.address) p.address = f.address;
  return p;
}

function fromHubspot(o: { id: string; properties: Record<string, string | null> }): CrmContact {
  const p = o.properties;
  const name = [p.firstname, p.lastname].filter(Boolean).join(" ").trim();
  return { id: o.id, name: name || null, email: p.email || null, phone: p.phone || null, address: p.address || null };
}

/**
 * HubSpot refuses addresses it thinks are invalid (INVALID_EMAIL). The rest of the contact
 * is still worth saving, so try once more without the email instead of retrying forever.
 */
async function withoutBadEmail<T>(f: ContactFields, write: (g: ContactFields) => Promise<T>): Promise<T> {
  try {
    return await write(f);
  } catch (e) {
    if (!f.email || !(e instanceof Error) || !e.message.includes("INVALID_EMAIL")) throw e;
    console.warn("HubSpot refused an email address; saving the contact without it");
    return write({ ...f, email: null });
  }
}

/** HubSpot through a private app token with contact read and write access. */
export function hubspotCrm(token: string): Crm {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${HUBSPOT}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      throw new CrmRetryable(`HubSpot unreachable: ${e instanceof Error ? e.message : e}`);
    }
    if (res.status === 404 && method === "GET") return null as T;
    if (!res.ok) {
      const text = (await res.text()).slice(0, 300);
      const msg = `HubSpot ${method} ${path.split("?")[0]} failed: ${res.status} ${text}`;
      throw res.status === 429 || res.status >= 500 ? new CrmRetryable(msg) : new Error(msg);
    }
    return (res.status === 204 ? null : await res.json()) as T;
  }

  async function search(filterGroups: unknown[]): Promise<CrmContact[]> {
    const r = await call<{ results: { id: string; properties: Record<string, string | null> }[] }>(
      "POST", "/crm/v3/objects/contacts/search", { filterGroups, properties: PROPS, limit: 10 });
    return r.results.map(fromHubspot);
  }

  return {
    async findContacts({ phone, email }) {
      const digits = normalizePhone(phone);
      if (digits) {
        // HubSpot keeps a standardized copy of each phone (area code and number, no country code).
        const found = await search([
          { filters: [{ propertyName: "hs_searchable_calculated_phone_number", operator: "EQ", value: digits }] },
          { filters: [{ propertyName: "hs_searchable_calculated_mobile_number", operator: "EQ", value: digits }] },
        ]);
        if (found.length) return found;
      }
      const e = normalizeEmail(email);
      return e ? search([{ filters: [{ propertyName: "email", operator: "EQ", value: e }] }]) : [];
    },
    async getContact(id) {
      const o = await call<{ id: string; properties: Record<string, string | null> } | null>(
        "GET", `/crm/v3/objects/contacts/${encodeURIComponent(id)}?properties=${PROPS.join(",")}`);
      return o ? fromHubspot(o) : null;
    },
    async createContact(f) {
      const create = (g: ContactFields) => call<{ id: string; properties: Record<string, string | null> }>(
        "POST", "/crm/v3/objects/contacts", { properties: toProps(g) });
      return fromHubspot(await withoutBadEmail(f, create));
    },
    async updateContact(id, f) {
      await withoutBadEmail(f, async (g) => {
        const props = toProps(g);
        if (Object.keys(props).length) await call("PATCH", `/crm/v3/objects/contacts/${encodeURIComponent(id)}`, { properties: props });
      });
    },
    async createNote(contactId, body, at) {
      const o = await call<{ id: string }>("POST", "/crm/v3/objects/notes", {
        properties: { hs_timestamp: at.toISOString(), hs_note_body: body },
        // 202: HubSpot's association type for "note to contact".
        associations: [{ to: { id: contactId }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 202 }] }],
      });
      return o.id;
    },
    async updateNote(noteId, body) {
      await call("PATCH", `/crm/v3/objects/notes/${encodeURIComponent(noteId)}`, { properties: { hs_note_body: body } });
    },
  };
}

export function crmFromEnv(): Crm | null {
  const t = process.env.HUBSPOT_TOKEN;
  return t ? hubspotCrm(t) : null;
}
