import Link from "next/link";
import type { ReactNode } from "react";
import { db } from "@/lib/db";
import { deliveryDetail } from "@/lib/deliveries";
import { earlierWaiting, type MessageDetail } from "@/lib/review";
import { prepare } from "@/lib/worker";
import { chooseCrmContact, resolveCrmConflict } from "../../actions";
import { Card, fmt, LabelBadge, REASON, short } from "../../ui";
import DecisionForm from "./DecisionForm";

/** Marks the words that made a safety rule fire, so the reviewer sees them at once. */
function highlight(text: string, words: string[]): ReactNode {
  const found = words.filter(Boolean);
  if (!found.length) return text;
  const esc = found.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return text.split(new RegExp(`(${esc.join("|")})`, "gi")).map((part, i) =>
    i % 2 ? <mark key={i}>{part}</mark> : part);
}

/**
 * Req7-R3: everything behind a label, with the decision panel (Req7-R4). Used on its own
 * page and in the right-hand pane of the review screen.
 */
export default async function MessageView({ d, manager, reasons, nextHref }: {
  d: MessageDetail; manager: boolean; reasons: string[]; nextHref?: string;
}) {
  const { message: m, labels, decisions } = d;
  const latest = labels[0];
  const decided = decisions[0];
  const sent = await deliveryDetail(db(), m.id);
  const earlier = manager && !decided ? await earlierWaiting(db(), m.id) : [];
  let readable: ReturnType<typeof prepare> | null = null;
  try { readable = prepare(m); } catch { /* shown raw below */ }

  const title = readable?.input.subject || latest?.problem || (m.source === "form" ? "Web form message" : "Email");
  const from = readable ? [readable.given.name, readable.given.email, readable.given.phone].filter(Boolean).join(", ") : "Unknown sender";
  const safety = latest?.safety ?? [];
  const aiDiffers = latest?.ai_type && (latest.ai_type !== latest.type || latest.ai_urgency !== latest.urgency);

  return (
    <article>
      <div className="msg-head">
        <h2>{title}</h2>
        <p className="small">
          {from} · {m.source === "form" ? "Web form" : "Email"} · {fmt(m.received_at)} · <span title={m.id}>#{short(m.id)}</span>
          {d.job && d.job.status !== "done" ? <> · processing: {d.job.status}{d.job.last_error ? ` (${d.job.last_error})` : ""}</> : null}
        </p>
        <LabelBadge type={decided?.type ?? latest?.type ?? null} urgency={decided?.urgency ?? latest?.urgency ?? null} />
        {decided ? <span className="small"> · {decided.action === "approve" ? "Approved" : "Corrected"} by {decided.staff}, {fmt(decided.created_at)}</span> : null}
      </div>

      {reasons.length ? (
        <div className="whybox">
          <h3>Why this is here</h3>
          <ul>{reasons.map((r) => <li key={r}><b>{REASON[r]?.[0] ?? r}.</b> {REASON[r]?.[1] ?? ""}</li>)}</ul>
        </div>
      ) : null}

      <div className="cols">
        <div>
          <Card title="Message">
            {m.reply_to_id ? <p className="small">Reply to <Link href={`/messages/${m.reply_to_id}`}>#{short(m.reply_to_id)}</Link></p> : null}
            {readable
              ? <div className="msgtext">{highlight(readable.input.message, safety.map((h) => h.matched))}</div>
              : <p className="none">The message couldn&apos;t be read; the original is below.</p>}
            {d.attachments.map((a) => (
              <span key={a.id} className="file">
                {a.stored ? <a href={`/messages/${m.id}/attachments/${a.id}`}>{a.filename ?? a.content_type}</a> : (a.filename ?? a.content_type)}
                {" "}<span className="small">
                  {a.size ? `${Math.ceil(a.size / 1024)} KB · ` : ""}
                  {a.read_status === "read" ? (a.read_by && a.read_by !== "code" ? `read by the AI (${a.read_by})` : "text read") : unreadNote(a)}
                </span>
              </span>
            ))}
            {d.attachments.some((a) => a.text) ? (
              <details style={{ marginTop: 10 }}><summary>Text read from the attachments</summary>
                {d.attachments.filter((a) => a.text).map((a) => <pre key={a.id}>{a.filename}{"\n\n"}{a.text}</pre>)}
              </details>
            ) : null}
            {d.replies.length ? (
              <p className="small" style={{ marginTop: 10 }}>Replies: {d.replies.map((r) => <Link key={r.id} href={`/messages/${r.id}`} style={{ marginRight: 8 }}>{fmt(r.received_at)}</Link>)}</p>
            ) : null}
            <details style={{ marginTop: 10 }}><summary>Original, exactly as received</summary><pre>{m.raw_body}</pre></details>
          </Card>

          {latest ? (
            <Card title="Details pulled from the message">
              <table className="kv"><tbody>
                {([["Name", latest.contact_name], ["Email", latest.contact_email], ["Phone", latest.contact_phone],
                   ["Address", latest.contact_address], ["Problem", latest.problem]] as const).map(([k, v]) => (
                  <tr key={k}><th>{k}</th><td>{v ?? <span className="none">Not given</span>}</td></tr>
                ))}
              </tbody></table>
            </Card>
          ) : null}

          <Card title="Recent messages from this customer">
            {m.customer_match === "unclear" ? <p><strong>Several customers fit this sender.</strong> Check before acting.</p> : null}
            {d.customerMessages.length ? (
              <ul className="hist">{d.customerMessages.map((c) => (
                <li key={c.id}>
                  <Link href={`/messages/${c.id}`}>{c.problem ?? "Message"}</Link>
                  <div className="small">{fmt(c.received_at)} · {c.source} · {c.type ?? "No type"}, {c.urgency ?? "-"}</div>
                </li>
              ))}</ul>
            ) : <p className="small">{m.customer_id ? "None in the past 12 months." : "No customer is tied to this message."}</p>}
          </Card>

          <Card title="Sent on">
            {sent.deliveries.length ? (
              <table className="kv"><tbody>
                {sent.deliveries.map((x) => (
                  <tr key={x.target}>
                    <th>{x.target === "slack" ? "Slack #urgent" : "CRM"}</th>
                    <td>
                      {x.status === "done" ? (x.remote_id ? <span className="tag ok">{x.target === "slack" ? "Posted" : "Note added"}</span> : "Nothing to send")
                        : x.status === "held" ? <span className="tag urgent">Waiting for you</span>
                        : x.status === "queued" && x.last_error ? `Retrying (try ${x.attempts})` : x.status}
                      {x.last_error ? <span className="small"> · {x.last_error}</span> : null}
                      <span className="small"> · {fmt(x.updated_at)}</span>
                      {x.hold_reason === "crm_unclear" && x.detail?.matches ? (
                        <div style={{ marginTop: 8 }}>
                          <p>Several CRM contacts match. Which one is this customer?</p>
                          {x.detail.matches.map((c) => (
                            <form key={c.id} action={chooseCrmContact} style={{ marginBottom: 6 }}>
                              <input type="hidden" name="messageId" value={m.id} />
                              <input type="hidden" name="contactId" value={c.id} />
                              {[c.name, c.email, c.phone, c.address].filter(Boolean).join(" · ")} <span className="small">#{c.id}</span>{" "}
                              {manager ? <button className="btn">This one</button> : null}
                            </form>
                          ))}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody></table>
            ) : <p className="small">Not sent anywhere yet.{latest?.urgency === "Urgent" ? "" : " Non-urgent messages go to the CRM only, once reviewed."}</p>}
            {sent.conflicts.length ? (
              <>
                <h3 style={{ marginTop: 14 }}>Details that differ from the CRM</h3>
                <table className="table"><thead><tr><th>Field</th><th>In the CRM</th><th>In this message</th><th /></tr></thead><tbody>
                  {sent.conflicts.map((k) => (
                    <tr key={k.id}>
                      <td>{k.field}</td><td>{k.crm_value}</td><td>{k.message_value}</td>
                      <td>
                        {k.resolution ? <span className="small">{k.resolution === "kept" ? "CRM value kept" : "Replaced"} by {k.resolved_by}</span>
                          : manager ? (
                            <form action={resolveCrmConflict} style={{ display: "flex", gap: 6 }}>
                              <input type="hidden" name="messageId" value={m.id} />
                              <input type="hidden" name="conflictId" value={k.id} />
                              <button className="btn" name="choice" value="kept">Keep CRM</button>
                              <button className="btn" name="choice" value="replaced">Use new</button>
                            </form>
                          ) : <span className="small">Waiting for the manager</span>}
                      </td>
                    </tr>
                  ))}
                </tbody></table>
              </>
            ) : null}
          </Card>

          {decisions.length || labels.length > 1 ? (
            <Card title="History">
              <ul className="hist">
                {decisions.map((x) => (
                  <li key={x.id}>
                    <LabelBadge type={x.type} urgency={x.urgency} />
                    <div className="small">{x.action === "approve" ? "Approved" : "Corrected"} by {x.staff}, {fmt(x.created_at)}{x.note ? ` · “${x.note}”` : ""}</div>
                  </li>
                ))}
                {labels.slice(1).map((l) => (
                  <li key={l.id}><LabelBadge type={l.type} urgency={l.urgency} /><div className="small">Earlier label, {fmt(l.created_at)} · {l.prompt_version}</div></li>
                ))}
              </ul>
            </Card>
          ) : null}
        </div>

        <aside className="decide" aria-label="Decision">
          <div className="ai">
            <h3>{latest?.ai_type ? "AI said" : "Safety rules said"}</h3>
            {latest ? (
              <>
                <LabelBadge type={latest.ai_type ?? latest.type} urgency={latest.ai_urgency ?? latest.urgency} />
                <p className="small" style={{ marginTop: 8 }}>{latest.reason}</p>
                {safety.length ? <p className="small">Safety words found ({safety.map((h) => h.rule).join(", ")}){aiDiffers ? ", so it was set to urgent." : "."}</p> : null}
                <p className="small" style={{ margin: 0 }}>{latest.prompt_version} · {latest.model ?? "no AI"}{latest.error ? ` · error: ${latest.error}` : ""}</p>
              </>
            ) : <p className="small">Not labeled yet.</p>}
          </div>
          <div>
            {manager ? (
              <DecisionForm
                key={`${m.id}:${decided?.id ?? "none"}`}
                messageId={m.id}
                type={decided?.type ?? latest?.type ?? null}
                urgency={decided?.urgency ?? latest?.urgency ?? "Non-urgent"}
                decided={Boolean(decided)}
                safety={safety.length > 0}
                noCustomer={!m.customer_id}
                nextHref={nextHref}
                earlier={earlier.map((e) => ({ id: e.id, received: fmt(e.received_at), type: e.type, urgency: e.urgency, problem: e.problem, safety: e.safety }))}
              />
            ) : <p><b>View only.</b> The office manager approves and corrects labels.</p>}
          </div>
        </aside>
      </div>
    </article>
  );
}

/** Why a file wasn't read, in plain words (a photo or scan the AI found no text in isn't "unsupported"). */
function unreadNote(a: { read_status: string; content_type: string }) {
  if (a.read_status === "no_text" || (a.read_status === "unsupported" && a.content_type.startsWith("image/"))) return "no readable text: please open it";
  return { unsupported: "file type not read", too_large: "too large to read", failed: "couldn't be opened" }[a.read_status] ?? a.read_status;
}
