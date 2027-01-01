import Link from "next/link";
import { db } from "@/lib/db";
import { decisionLog, REASON_TEXT, reviewQueue, shadowMode } from "@/lib/review";
import { requireStaff } from "@/lib/session";
import { fmt, LabelBadge, row, short, table } from "../ui";

export const dynamic = "force-dynamic";

const tab = (active: boolean) => ({
  padding: "6px 14px", border: "1px solid #ccc", borderBottom: active ? "2px solid #1d76db" : "1px solid #ccc",
  fontWeight: active ? 700 : 400, textDecoration: "none", color: "inherit",
});

// Req7-R1: the review queue and the decision log as two tabs on one screen.
export default async function ReviewPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  await requireStaff();
  const showLog = (await searchParams).tab === "log";
  const queue = await reviewQueue(db());
  return (
    <>
      <h1>Review</h1>
      {shadowMode() ? <p><em>Shadow mode is on: every message waits for a person.</em></p> : null}
      <nav style={{ display: "flex", gap: 4, marginBottom: 16 }}>
        <Link href="/review" style={tab(!showLog)}>Queue ({queue.length})</Link>
        <Link href="/review?tab=log" style={tab(showLog)}>Decision log</Link>
      </nav>
      {showLog ? <Log /> : <Queue items={queue} />}
    </>
  );
}

function Queue({ items }: { items: Awaited<ReturnType<typeof reviewQueue>> }) {
  if (!items.length) return <p>Nothing waiting.</p>;
  return (
    <table style={table}>
      <thead><tr style={{ textAlign: "left" }}><th>Received</th><th>Label</th><th>Why it&apos;s here</th><th>Summary</th></tr></thead>
      <tbody>
        {items.map((i) => (
          <tr key={i.id} style={row}>
            <td><Link href={`/messages/${i.id}`}>{fmt(i.received_at)}</Link><br /><small>{i.source} · {short(i.id)}</small></td>
            <td><LabelBadge type={i.type} urgency={i.urgency} /></td>
            <td><ul style={{ margin: 0, paddingLeft: 18 }}>{i.review.map((r) => <li key={r}>{REASON_TEXT[r] ?? r}</li>)}</ul></td>
            <td>{[i.contact_name, i.problem].filter(Boolean).join(": ") || <em>{i.last_error ?? "-"}</em>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

async function Log() {
  const log = await decisionLog(db());
  if (!log.length) return <p>No decisions yet.</p>;
  return (
    <table style={table}>
      <thead><tr style={{ textAlign: "left" }}><th>When</th><th>Who</th><th>AI said</th><th>Decision</th><th>Why</th></tr></thead>
      <tbody>
        {log.map((e) => (
          <tr key={e.id} style={row}>
            <td><Link href={`/messages/${e.message_id}`}>{fmt(e.created_at)}</Link></td>
            <td>{e.staff}</td>
            <td>
              {e.ai_urgency ? <LabelBadge type={e.ai_type} urgency={e.ai_urgency} /> : <em>No AI label</em>}
              {e.prompt_version ? <div><small>{e.prompt_version}</small></div> : null}
            </td>
            <td>{e.action === "approve" ? "Approved " : "Corrected to "}<LabelBadge type={e.type} urgency={e.urgency} /></td>
            <td>{e.note ?? ""}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
