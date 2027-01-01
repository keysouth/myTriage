import Link from "next/link";
import { db } from "@/lib/db";
import { recentMessages, type MessageRow } from "@/lib/intake";
import { requireStaff } from "@/lib/session";
import { prepare } from "@/lib/worker";

/** What the message says, readable: sender, subject and text. Falls back to the raw body. */
function Summary({ r }: { r: MessageRow }) {
  try {
    const p = prepare(r);
    const who = [p.given.name, p.given.email, p.given.phone].filter(Boolean).join(" · ");
    return (
      <div>
        <div><strong>{who}</strong></div>
        {p.input.subject ? <div>Subject: {p.input.subject}</div> : null}
        <div style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{p.input.message.slice(0, 600)}</div>
        {p.input.attachment ? <small>Attachments: {p.input.attachment}</small> : null}
      </div>
    );
  } catch {
    return <code style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{r.raw_body.slice(0, 600)}</code>;
  }
}

const short = (id: string) => id.slice(0, 8);

export const dynamic = "force-dynamic";

export default async function MessagesPage() {
  await requireStaff(); // customer details are for signed-in staff only (Req7-R2)
  const rows = await recentMessages(db());
  return (
    <>
      <h1>All messages</h1>
      <p><Link href="/contact">Open the contact form</Link></p>
      {rows.length === 0 ? (
        <p>No messages yet.</p>
      ) : (
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ textAlign: "left" }}>
              <th>Received</th><th>Source</th><th>Message</th><th>Customer</th><th>Label</th><th>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} id={r.id} style={{ borderTop: "1px solid #ddd", verticalAlign: "top" }}>
                <td><Link href={`/messages/${r.id}`}>{new Date(r.received_at).toLocaleString()}</Link><br /><small>{short(r.id)}</small></td>
                <td>{r.source}</td>
                <td>
                  {r.reply_to_id ? <div><small>Reply to <Link href={`/messages/${r.reply_to_id}`}>{short(r.reply_to_id)}</Link></small></div> : null}
                  <Summary r={r} />
                </td>
                <td>
                  {r.customer_match === "unclear" ? <strong>Unclear: needs a person</strong>
                    : r.customer_id ? <>{r.customer_match === "new" ? "New" : "Known"} customer <small>{short(r.customer_id)}</small></>
                    : "-"}
                </td>
                <td>
                  {r.urgency ? (
                    <>
                      <strong style={{ color: r.urgency === "Urgent" ? "#b00020" : undefined }}>
                        {r.type ?? "Unlabeled"} · {r.urgency}
                      </strong>
                      <div>{r.reason}</div>
                      {r.contact_name || r.problem ? <div><em>{[r.contact_name, r.problem].filter(Boolean).join(": ")}</em></div> : null}
                      {r.review?.length ? <div>Review: {r.review.join(", ")}</div> : null}
                      <small>{r.prompt_version} · {r.model ?? "no AI"}</small>
                    </>
                  ) : "-"}
                </td>
                <td>{r.job_status ?? "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
