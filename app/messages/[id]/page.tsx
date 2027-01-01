import Link from "next/link";
import { notFound } from "next/navigation";
import { chooseCrmContact, resolveCrmConflict } from "../../actions";
import { db } from "@/lib/db";
import { deliveryDetail } from "@/lib/deliveries";
import { messageDetail, REASON_TEXT } from "@/lib/review";
import { requireStaff } from "@/lib/session";
import { prepare } from "@/lib/worker";
import { fmt, LabelBadge, row, Section, short, table } from "../../ui";
import DecisionForm from "./DecisionForm";

export const dynamic = "force-dynamic";

// Req7-R3: everything behind a label on one page.
export default async function MessagePage({ params }: { params: Promise<{ id: string }> }) {
  const staff = await requireStaff();
  const { id } = await params;
  const d = await messageDetail(db(), id);
  if (!d) notFound();

  const { message: m, labels, decisions } = d;
  const sent = await deliveryDetail(db(), id);
  const manager = staff.role === "manager";
  const latest = labels[0];
  const decided = decisions[0];
  let readable: ReturnType<typeof prepare> | null = null;
  try { readable = prepare(m); } catch { /* shown raw below */ }

  return (
    <>
      <p><Link href="/review">← Review</Link> · <Link href="/messages">All messages</Link></p>
      <h1 style={{ marginBottom: 4 }}>
        {latest ? <LabelBadge type={decided?.type ?? latest.type} urgency={decided?.urgency ?? latest.urgency} /> : "Not labeled yet"}
      </h1>
      <p style={{ marginTop: 0 }}>
        {m.source} · received {fmt(m.received_at)} · {short(m.id)}
        {d.job ? <> · processing: {d.job.status}{d.job.last_error ? ` (${d.job.last_error})` : ""}</> : null}
        {decided ? <> · <strong>{decided.action === "approve" ? "approved" : "corrected"} by {decided.staff}</strong></> : null}
      </p>

      <Section title="The message">
        {m.reply_to_id ? <p>Reply to <Link href={`/messages/${m.reply_to_id}`}>{short(m.reply_to_id)}</Link></p> : null}
        {readable ? (
          <>
            <p><strong>From:</strong> {[readable.given.name, readable.given.email, readable.given.phone].filter(Boolean).join(" · ")}</p>
            {readable.input.subject ? <p><strong>Subject:</strong> {readable.input.subject}</p> : null}
            <div style={{ whiteSpace: "pre-wrap", background: "#f6f8fa", padding: 12 }}>{readable.input.message}</div>
          </>
        ) : <p><em>The message couldn&apos;t be read; the original is below.</em></p>}
        {d.replies.length ? (
          <p>Replies: {d.replies.map((r) => <Link key={r.id} href={`/messages/${r.id}`} style={{ marginRight: 8 }}>{fmt(r.received_at)}</Link>)}</p>
        ) : null}
        <details><summary>Original, exactly as received</summary>
          <pre style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", fontSize: 12 }}>{m.raw_body}</pre>
        </details>
      </Section>

      {d.attachments.length ? (
        <Section title="Attachments">
          {d.attachments.map((a) => (
            <div key={a.id} style={{ marginBottom: 12 }}>
              {a.stored ? <a href={`/messages/${m.id}/attachments/${a.id}`}>{a.filename ?? a.content_type}</a> : (a.filename ?? a.content_type)}
              {" "}<small>({a.content_type}{a.size ? `, ${Math.ceil(a.size / 1024)} KB` : ""}) · {a.read_status === "read" ? "text read" : a.read_status.replace("_", " ")}</small>
              {a.text ? <details><summary>Text read from the file</summary><pre style={{ whiteSpace: "pre-wrap", fontSize: 12 }}>{a.text}</pre></details> : null}
            </div>
          ))}
        </Section>
      ) : null}

      <Section title="Label">
        {latest ? (
          <>
            <p><LabelBadge type={latest.type} urgency={latest.urgency} />{" "}
              {latest.ai_type && (latest.ai_type !== latest.type || latest.ai_urgency !== latest.urgency)
                ? <small>(the AI said {latest.ai_type} · {latest.ai_urgency}; the safety rules raised it)</small> : null}
            </p>
            <p><strong>Reason:</strong> {latest.reason}</p>
            {latest.review.length ? <ul>{latest.review.map((r) => <li key={r}>{REASON_TEXT[r] ?? r}</li>)}</ul> : null}
            <p><small>{latest.prompt_version} · {latest.model ?? "no AI"}{latest.error ? ` · error: ${latest.error}` : ""}</small></p>
          </>
        ) : <p>No label yet.</p>}
      </Section>

      {latest ? (
        <Section title="Details pulled out">
          <table style={table}><tbody>
            {([["Name", latest.contact_name], ["Email", latest.contact_email], ["Phone", latest.contact_phone],
               ["Address", latest.contact_address], ["Problem", latest.problem]] as const).map(([k, v]) => (
              <tr key={k} style={row}><th style={{ textAlign: "left", width: 120 }}>{k}</th><td>{v ?? <em>not in the message</em>}</td></tr>
            ))}
          </tbody></table>
        </Section>
      ) : null}

      <Section title="Customer's recent messages">
        {m.customer_match === "unclear" ? <p><strong>Several customers fit this sender.</strong> Check before acting.</p> : null}
        {d.customerMessages.length ? (
          <ul>{d.customerMessages.map((c) => (
            <li key={c.id}><Link href={`/messages/${c.id}`}>{fmt(c.received_at)}</Link> {c.source} · <LabelBadge type={c.type} urgency={c.urgency} />{c.problem ? ` · ${c.problem}` : ""}</li>
          ))}</ul>
        ) : <p>{m.customer_id ? "No other messages in the past 12 months." : "No customer tied to this message."}</p>}
      </Section>

      <Section title="Sent on">
        {sent.deliveries.length ? (
          <table style={table}><tbody>
            {sent.deliveries.map((x) => (
              <tr key={x.target} style={row}>
                <th style={{ textAlign: "left", width: 120 }}>{x.target === "slack" ? "Slack #urgent" : "CRM"}</th>
                <td>
                  {x.status === "done" ? (x.remote_id ? (x.target === "slack" ? "Posted" : `Note ${x.remote_id}`) : "Nothing to send")
                    : x.status === "held" ? <strong>Waiting for you</strong>
                    : x.status === "queued" && x.last_error ? `Retrying (try ${x.attempts})` : x.status}
                  {x.last_error ? <small> · {x.last_error}</small> : null}
                  <small> · {fmt(x.updated_at)}</small>
                  {x.hold_reason === "crm_unclear" && x.detail?.matches ? (
                    <div>
                      <p>Several CRM contacts match. Which one is this customer?</p>
                      {x.detail.matches.map((c) => (
                        <form key={c.id} action={chooseCrmContact} style={{ marginBottom: 4 }}>
                          <input type="hidden" name="messageId" value={m.id} />
                          <input type="hidden" name="contactId" value={c.id} />
                          {[c.name, c.email, c.phone, c.address].filter(Boolean).join(" · ")} (#{c.id}){" "}
                          {manager ? <button>This one</button> : null}
                        </form>
                      ))}
                    </div>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody></table>
        ) : <p>Not sent anywhere yet. {latest?.urgency === "Urgent" ? "" : "Non-urgent messages go to the CRM only, once reviewed."}</p>}
        {sent.conflicts.length ? (
          <>
            <h3 style={{ fontSize: 15 }}>Details that differ from the CRM</h3>
            <table style={table}><tbody>
              <tr style={row}><th style={{ textAlign: "left" }}>Field</th><th style={{ textAlign: "left" }}>In the CRM</th><th style={{ textAlign: "left" }}>In this message</th><th /></tr>
              {sent.conflicts.map((k) => (
                <tr key={k.id} style={row}>
                  <td>{k.field}</td><td>{k.crm_value}</td><td>{k.message_value}</td>
                  <td>
                    {k.resolution ? <small>{k.resolution === "kept" ? "CRM value kept" : "Replaced"} by {k.resolved_by}</small>
                      : manager ? (
                        <form action={resolveCrmConflict} style={{ display: "flex", gap: 4 }}>
                          <input type="hidden" name="messageId" value={m.id} />
                          <input type="hidden" name="conflictId" value={k.id} />
                          <button name="choice" value="kept">Keep CRM</button>
                          <button name="choice" value="replaced">Use new</button>
                        </form>
                      ) : <small>waiting for the manager</small>}
                  </td>
                </tr>
              ))}
            </tbody></table>
          </>
        ) : null}
      </Section>

      <Section title="Decision">
        {manager
          ? <DecisionForm messageId={m.id} type={decided?.type ?? latest?.type ?? null} urgency={decided?.urgency ?? latest?.urgency ?? "Non-urgent"} />
          : <p>Only the office manager can approve or correct labels.</p>}
        {decisions.length ? (
          <>
            <h3 style={{ fontSize: 15 }}>History</h3>
            <ul>{decisions.map((x) => (
              <li key={x.id}>{fmt(x.created_at)} · {x.staff} {x.action === "approve" ? "approved" : "corrected to"} <LabelBadge type={x.type} urgency={x.urgency} />{x.note ? ` · "${x.note}"` : ""}</li>
            ))}</ul>
          </>
        ) : null}
        {labels.length > 1 ? (
          <details><summary>Earlier labels ({labels.length - 1})</summary>
            <ul>{labels.slice(1).map((l) => <li key={l.id}>{fmt(l.created_at)} · <LabelBadge type={l.type} urgency={l.urgency} /> · {l.prompt_version}</li>)}</ul>
          </details>
        ) : null}
      </Section>
    </>
  );
}
