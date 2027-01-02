import Link from "next/link";
import { db } from "@/lib/db";
import { decisionLog, messageDetail, reviewQueue } from "@/lib/review";
import { requireStaff } from "@/lib/session";
import MessageView from "../messages/[id]/MessageView";
import { fmt, LabelBadge, reasonTitle, waiting } from "../ui";

export const dynamic = "force-dynamic";

// Req7-R1: the review queue and the decision log on one screen. The queue is a list on the
// left and the chosen message on the right, as in the review-screen prototype.
export default async function ReviewPage({ searchParams }: { searchParams: Promise<{ tab?: string; id?: string }> }) {
  const staff = await requireStaff();
  const { tab, id } = await searchParams;
  if (tab === "log") return <Log />;

  const queue = await reviewQueue(db());
  const selId = id ?? queue[0]?.id;
  const d = selId ? await messageDetail(db(), selId) : null;
  const at = queue.findIndex((q) => q.id === selId);
  // After a decision, go on to the next item (or the one before, at the end of the list).
  const next = at >= 0 ? (queue[at + 1] ?? queue[at - 1]) : undefined;

  return (
    <div className={`split ${id ? "has-sel" : ""}`}>
      <nav className="queue" aria-label="Review queue">
        <div className="queue-head">{queue.length} waiting · urgent first, then oldest</div>
        {queue.length ? queue.map((q) => (
          <Link key={q.id} href={`/review?id=${q.id}`} className="qrow" aria-current={q.id === selId ? "true" : undefined}>
            <span className="top"><span>{q.contact_name ?? (q.source === "form" ? "Web form" : "Email")}</span><span>waiting {waiting(q.received_at)}</span></span>
            <strong>{q.problem ?? q.last_error ?? "No summary"}</strong>
            <LabelBadge type={q.type} urgency={q.urgency} />
            <div className="why">{q.review.map(reasonTitle).join(" · ")}</div>
          </Link>
        )) : (
          <div className="empty"><h2>Nothing to review</h2><p>New messages that need a person will show here.</p></div>
        )}
      </nav>
      <section className="pane" aria-label="Message">
        <Link href="/review" className="btn back">Back to the list</Link>
        {d ? (
          <MessageView
            d={d}
            manager={staff.role === "manager"}
            reasons={queue[at]?.review ?? []}
            nextHref={next ? `/review?id=${next.id}` : "/review"}
          />
        ) : (
          <div className="empty"><h2>All caught up</h2><p>Open the <Link href="/review?tab=log">decision log</Link> to see what was decided.</p></div>
        )}
      </section>
    </div>
  );
}

async function Log() {
  const log = await decisionLog(db());
  return (
    <div className="page">
      <div className="page-head">
        <h1>Decision log</h1>
        <p className="small">Every decision is kept. A later correction adds a new line and never replaces the old one.</p>
      </div>
      {log.length ? (
        <table className="table">
          <thead><tr><th>When</th><th>Message</th><th>AI said</th><th>Final label</th><th>Decided by</th><th>Note</th></tr></thead>
          <tbody>
            {log.map((e) => {
              const changed = e.type !== e.ai_type || e.urgency !== e.ai_urgency;
              return (
                <tr key={e.id}>
                  <td>{fmt(e.created_at)}</td>
                  <td><Link href={`/messages/${e.message_id}`}>{e.problem ?? "Message"}</Link><div className="small">{e.contact_name ?? ""}</div></td>
                  <td>{e.ai_urgency ? <LabelBadge type={e.ai_type} urgency={e.ai_urgency} /> : <span className="none">No AI label</span>}
                    {e.prompt_version ? <div className="small">{e.prompt_version}</div> : null}</td>
                  <td><LabelBadge type={e.type} urgency={e.urgency} /><div className="small">{e.action === "approve" ? "Approved" : changed ? "Corrected" : "Unchanged"}</div></td>
                  <td>{e.staff}</td>
                  <td>{e.note ?? <span className="small">None</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : <p className="empty">No decisions yet.</p>}
    </div>
  );
}
