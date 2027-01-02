import { db } from "@/lib/db";
import { currentStaff } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Downloads a stored attachment, for signed-in staff only. Always as a download, never shown inline. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string; aid: string }> }) {
  if (!(await currentStaff())) return new Response("Sign in first", { status: 401 });
  const { id, aid } = await ctx.params;
  const uuid = /^[0-9a-f-]{36}$/i;
  if (!uuid.test(id) || !uuid.test(aid)) return new Response("Not found", { status: 404 });
  const [a] = await db().query<{ filename: string | null; content: Uint8Array | null }>(
    `select filename, content from attachments where id = $1 and message_id = $2`, [aid, id]);
  if (!a?.content) return new Response("Not found", { status: 404 });
  const name = (a.filename ?? "attachment").replace(/[^\w.\- ]+/g, "_");
  return new Response(new Uint8Array(a.content), {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${name}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
