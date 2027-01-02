import type { ReactNode } from "react";

/** Small shared pieces for the staff screens. */
export const fmt = (d: Date | string) => new Date(d).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
export const short = (id: string) => id.slice(0, 8);

/** "12 min", "3 h 5 min", "2 days". */
export function waiting(d: Date | string): string {
  const n = Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 60_000));
  if (n < 60) return `${n} min`;
  if (n < 48 * 60) return `${Math.floor(n / 60)} h ${n % 60} min`;
  return `${Math.floor(n / 1440)} days`;
}

export function LabelBadge({ type, urgency }: { type: string | null; urgency: string | null }) {
  return (
    <span className="tags">
      <span className="tag">{type ?? "No type yet"}</span>
      {urgency ? <span className={`tag ${urgency === "Urgent" ? "urgent" : ""}`}>{urgency}</span> : null}
    </span>
  );
}

export function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card">
      <h3>{title}</h3>
      <div className="body">{children}</div>
    </section>
  );
}

/** Short titles and explanations for each reason an item is in the queue (Req6-R1). */
export const REASON: Record<string, [string, string]> = {
  other: ["The AI chose “Other”", "It didn't fit repair, quote, billing or complaint, so nobody owns it yet."],
  disagrees_with_safety_rules: ["Safety rules and AI disagree", "A safety word was found but the AI said non-urgent. It stays urgent until you decide."],
  invalid_result: ["AI answer not usable", "The AI's answer failed a check, so only the safety rules labeled it. Pick a type."],
  ai_unavailable: ["AI unavailable", "Only the safety rules labeled this message. Pick a type."],
  customer_unclear: ["Unclear customer", "Several customers share this phone number or email address."],
  attachment_unreadable: ["Attachment couldn't be read", "Open the file and check it for details the label may have missed."],
  set_aside: ["Processing failed", "The message couldn't be processed after three tries."],
  shadow_mode: ["Trial mode", "Every message is reviewed during the trial."],
  flood: ["Flood from one sender", "This sender went past the hourly limit, so the AI wasn't used. Only the safety rules labeled it."],
  crm_conflict: ["Details differ from the CRM", "Choose which value the CRM should keep, under “Sent on”."],
  crm_unclear: ["Several CRM contacts match", "Pick the right contact under “Sent on”."],
};
export const reasonTitle = (r: string) => REASON[r]?.[0] ?? r;
