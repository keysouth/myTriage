import Link from "next/link";
import { db } from "@/lib/db";
import { recentMessages, type MessageRow } from "@/lib/intake";
import { requireStaff } from "@/lib/session";
import { prepare } from "@/lib/worker";
import { fmt, LabelBadge } from "../ui";

/** What the message says, readable: sender, subject and text. Falls back to the raw body. */
function Summary({ r }: { r: MessageRow }) {
  try {
    const p = prepare(r);
    const who = [p.given.name, p.given.email, p.given.phone].filter(Boolean).join(" · ");
    return (
      <div>
        <div><strong>{who}</strong></div>
        {p.input.subject ? <div>{p.input.subject}</div> : null}
        <div className="small" style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{p.input.message.slice(0, 300)}{p.input.message.length > 300 ? "…" : ""}</div>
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
    <div className="page">
      <div className="page-head">
        <h1>All messages</h1>
        <Link href="/contact" className="small">Open the website contact form</Link>
      </div>
      {rows.length === 0 ? (
        <p className="empty">No messages yet.</p>
      ) : (
        <table className="table">
          <thead>
            <tr><th>Received</th><th>Message</th><th>Customer</th><th>Label</th><th>Status</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} id={r.id}>
                <td style={{ whiteSpace: "nowrap" }}>
                  <Link href={`/messages/${r.id}`}>{fmt(r.received_at)}</Link>
                  <div className="small">{r.source === "form" ? "Web form" : "Email"} · #{short(r.id)}</div>
                </td>
                <td>
                  {r.reply_to_id ? <div className="small">Reply to <Link href={`/messages/${r.reply_to_id}`}>#{short(r.reply_to_id)}</Link></div> : null}
                  <Summary r={r} />
                </td>
                <td>
                  {r.customer_match === "unclear" ? <span className="tag urgent">Unclear</span>
                    : r.customer_id ? <span className="small">{r.customer_match === "new" ? "New" : "Known"} customer</span>
                    : "-"}
                </td>
                <td>
                  {r.urgency ? (
                    <>
                      <LabelBadge type={r.type} urgency={r.urgency} />
                      {r.problem ? <div className="small" style={{ marginTop: 4 }}>{r.problem}</div> : null}
                    </>
                  ) : <span className="small">Not labeled</span>}
                </td>
                <td className="small">{r.job_status ?? "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
