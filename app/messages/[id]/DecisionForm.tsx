"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState } from "react";
import { recordDecision } from "../../actions";

const TYPES = ["Repair", "Quote", "Billing", "Complaint", "Other"];
const URGENCIES = ["Urgent", "Non-urgent"];

interface Props {
  messageId: string;
  /** The label that counts now: the latest decision, or the AI's label. */
  type: string | null;
  urgency: string;
  decided: boolean;
  /** A safety rule fired, so the message may already be on #urgent. */
  safety: boolean;
  /** No customer could be tied to the message, so nothing goes to the CRM. */
  noCustomer: boolean;
  /** Where to go after deciding (the next item in the queue). */
  nextHref?: string;
  /** The same customer's earlier messages still waiting, offered to close with this one. */
  earlier?: { id: string; received: string; type: string | null; urgency: string; problem: string | null; safety: boolean }[];
}

/** Says what the decision will do, so nothing is sent on by surprise (Req6-R4, Req7-R5). */
function whatHappens(p: Props, type: string, urgency: string): string {
  const crm = p.noCustomer ? "Nothing goes to the CRM until the customer is sorted out" : p.decided ? "Updates the CRM note" : "Adds a note to the customer's CRM record";
  let slack = "";
  if (urgency === "Urgent") slack = p.decided && p.urgency === "Urgent" ? "" : p.safety && !p.decided ? " and marks the #urgent post as reviewed" : " and posts to #urgent";
  else if (p.urgency === "Urgent" && (p.decided || p.safety)) slack = " and marks the #urgent post as corrected";
  return `${crm}${slack}.`;
}

/** Req7-R4: approve the label, or pick a new type and urgency with an optional note. */
export default function DecisionForm(p: Props) {
  const router = useRouter();
  const [state, action, pending] = useActionState(recordDecision, {});
  const [type, setType] = useState(p.type ?? "");
  const [urgency, setUrgency] = useState(p.urgency);
  const changed = type !== (p.type ?? "") || urgency !== p.urgency;

  useEffect(() => {
    if (!state.done) return;
    // The next item may be one of the messages just closed, so start the queue again.
    if (p.nextHref) router.push(state.closed ? "/review" : p.nextHref);
    else router.refresh();
  }, [state, p.nextHref, router]);

  let label: string;
  let disabled = pending;
  if (!type) { label = "Pick a type first"; disabled = true; }
  else if (p.decided) { label = changed ? "Save correction" : "Change the label to correct it"; disabled ||= !changed; }
  else label = changed ? "Correct and send on" : "Approve and send on";

  return (
    <form action={action}>
      <input type="hidden" name="messageId" value={p.messageId} />
      <input type="hidden" name="action" value={changed || !p.type ? "correct" : "approve"} />
      <fieldset>
        <legend>Type</legend>
        <div className="chips">
          {TYPES.map((t) => (
            <label key={t}><input type="radio" name="type" value={t} checked={type === t} onChange={() => setType(t)} /><span>{t}</span></label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>Urgency</legend>
        <div className="chips">
          {URGENCIES.map((u) => (
            <label key={u}><input type="radio" name="urgency" value={u} checked={urgency === u} onChange={() => setUrgency(u)} /><span>{u}</span></label>
          ))}
        </div>
      </fieldset>
      <label className="lbl" htmlFor="note">Note <span className="small">(optional)</span></label>
      <textarea id="note" name="note" maxLength={1000} placeholder={changed ? "Why you changed it" : ""} />
      {p.earlier?.length && !p.decided ? (
        <fieldset className="earlier">
          <legend>Also close earlier messages from this customer</legend>
          <p className="small" style={{ marginTop: 0 }}>Ticked ones are approved with their own labels and logged as closed with this one.</p>
          <div className="earlier-list">
          {p.earlier.map((e) => (
            <label key={e.id} className="earlier-row">
              <input type="checkbox" name="close" value={e.id} defaultChecked={!e.safety} />
              <span>
                <b>{e.type} · {e.urgency}</b>{e.safety ? <span className="tag urgent" style={{ marginLeft: 6 }}>Safety rule: check it first</span> : null}
                <br /><span className="small">{e.received}{e.problem ? ` · ${e.problem}` : ""}</span>
                {e.urgency === "Urgent" && !e.safety ? <><br /><span className="small"><b>Posts to #urgent</b> when closed.</span></> : null}
              </span>
            </label>
          ))}
          </div>
        </fieldset>
      ) : null}
      <button className="btn primary block" disabled={disabled}>{pending ? "Saving…" : label}</button>
      {!disabled && type ? <p className="small" style={{ marginTop: 8 }}>{whatHappens(p, type, urgency)}</p> : null}
      {state.error ? <p className="msg-err">{state.error}</p> : null}
      {state.done && !p.nextHref ? <p className="msg-ok">Saved and sent on{state.closed ? `, with ${state.closed} earlier message${state.closed > 1 ? "s" : ""} closed` : ""}.</p> : null}
    </form>
  );
}
