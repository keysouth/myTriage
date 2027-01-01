import type { ReactNode } from "react";

/** Small shared pieces for the staff screens. */
export const fmt = (d: Date | string) => new Date(d).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
export const short = (id: string) => id.slice(0, 8);

export function LabelBadge({ type, urgency }: { type: string | null; urgency: string | null }) {
  return (
    <strong style={{ color: urgency === "Urgent" ? "#b00020" : undefined }}>
      {type ?? "Unlabeled"} · {urgency ?? "-"}
    </strong>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={{ margin: "20px 0" }}>
      <h2 style={{ fontSize: 18, borderBottom: "1px solid #ddd", paddingBottom: 4 }}>{title}</h2>
      {children}
    </section>
  );
}

export const table = { width: "100%", borderCollapse: "collapse" as const };
export const row = { borderTop: "1px solid #ddd", verticalAlign: "top" as const };
