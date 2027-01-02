import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { messageDetail, reviewQueue } from "@/lib/review";
import { requireStaff } from "@/lib/session";
import MessageView from "./MessageView";

export const dynamic = "force-dynamic";

// Req7-R3: everything behind a label on one page.
export default async function MessagePage({ params }: { params: Promise<{ id: string }> }) {
  const staff = await requireStaff();
  const { id } = await params;
  const d = await messageDetail(db(), id);
  if (!d) notFound();
  const queued = (await reviewQueue(db())).find((q) => q.id === id);
  return (
    <div className="page">
      <p className="small"><Link href="/review">Review queue</Link> · <Link href="/messages">All messages</Link></p>
      <MessageView d={d} manager={staff.role === "manager"} reasons={queued?.review ?? []} />
    </div>
  );
}
