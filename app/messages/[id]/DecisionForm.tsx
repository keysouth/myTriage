"use client";

import { useActionState } from "react";
import { recordDecision } from "../../actions";

const TYPES = ["Repair", "Quote", "Billing", "Complaint", "Other"];

/** Req7-R4: approve the label, or pick a new type and urgency with an optional note. */
export default function DecisionForm({ messageId, type, urgency }: { messageId: string; type: string | null; urgency: string }) {
  const [state, action, pending] = useActionState(recordDecision, {});
  return (
    <form action={action} style={{ display: "grid", gap: 8, maxWidth: 520 }}>
      <input type="hidden" name="messageId" value={messageId} />
      <div>
        <label>Type{" "}
          <select name="type" defaultValue={type ?? ""}>
            <option value="" disabled>Pick a type</option>
            {TYPES.map((t) => <option key={t}>{t}</option>)}
          </select>
        </label>{" "}
        <label>Urgency{" "}
          <select name="urgency" defaultValue={urgency}>
            <option>Urgent</option>
            <option>Non-urgent</option>
          </select>
        </label>
      </div>
      <label>Why (optional)<br /><textarea name="note" rows={2} style={{ width: "100%" }} maxLength={1000} /></label>
      <div style={{ display: "flex", gap: 8 }}>
        {type ? <button name="action" value="approve" disabled={pending}>Approve as labeled</button> : null}
        <button name="action" value="correct" disabled={pending}>Save correction</button>
      </div>
      {state.error ? <p style={{ color: "#b00020" }}>{state.error}</p> : null}
      {state.done ? <p style={{ color: "#137333" }}>Saved.</p> : null}
    </form>
  );
}
