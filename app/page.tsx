import Link from "next/link";
import { db } from "@/lib/db";
import { recentMessages } from "@/lib/intake";

export const dynamic = "force-dynamic";

export default async function Home() {
  // Customer details need sign-in (Req7-R2). Until that exists, the list only
  // shows in the test setup.
  if (process.env.APP_ENV !== "test") {
    return <p>The message list is turned off until staff sign-in is built.</p>;
  }
  const rows = await recentMessages(db());
  return (
    <>
      <h1>Messages</h1>
      <p><Link href="/contact">Open the contact form</Link></p>
      {rows.length === 0 ? (
        <p>No messages yet.</p>
      ) : (
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ textAlign: "left" }}>
              <th>Received</th><th>Source</th><th>Message</th><th>Label</th><th>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} style={{ borderTop: "1px solid #ddd", verticalAlign: "top" }}>
                <td>{new Date(r.received_at).toLocaleString()}</td>
                <td>{r.source}</td>
                <td><code style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{r.raw_body}</code></td>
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
