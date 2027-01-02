"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { endSession, requestLoginLink, signInWithToken } from "@/lib/auth";
import { db } from "@/lib/db";
import { connectorsFromEnv, deliverSoon, pickCrmContact, resolveConflict } from "@/lib/deliveries";
import { sendLoginLink } from "@/lib/mailer";
import { closeEarlier, decide } from "@/lib/review";
import { appUrl, requireManager, SESSION_COOKIE, sessionId, setSessionCookie } from "@/lib/session";

// Server actions can be called directly with a POST, so each one checks who is asking.

export async function askForLink(_prev: unknown, form: FormData): Promise<{ sent: boolean; error?: string }> {
  const email = String(form.get("email") ?? "").slice(0, 320);
  if (!email.includes("@")) return { sent: false, error: "Enter your email address." };
  try {
    await requestLoginLink(db(), email, appUrl(), sendLoginLink);
  } catch (e) {
    console.error("sign-in link failed", e);
    return { sent: false, error: "The link couldn't be sent. Try again in a minute." };
  }
  // The same answer whether or not the address is invited.
  return { sent: true };
}

export async function signIn(form: FormData) {
  const id = await signInWithToken(db(), String(form.get("token") ?? ""));
  if (!id) redirect("/login?expired=1");
  await setSessionCookie(id);
  redirect("/review");
}

export async function signOut() {
  await endSession(db(), await sessionId());
  (await cookies()).delete(SESSION_COOKIE);
  redirect("/login");
}

export async function recordDecision(_prev: unknown, form: FormData): Promise<{ error?: string; done?: boolean; closed?: number }> {
  const staff = await requireManager().catch(() => null);
  if (!staff) return { error: "Only the office manager can approve or correct." };
  const messageId = String(form.get("messageId") ?? "");
  try {
    await decide(db(), {
      messageId,
      staffId: staff.id,
      action: form.get("action") === "approve" ? "approve" : "correct",
      type: String(form.get("type") ?? "") || null,
      urgency: String(form.get("urgency") ?? ""),
      note: String(form.get("note") ?? "") || null,
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Couldn't save" };
  }
  sendOn(messageId);
  // The ticked earlier messages from the same customer, each approved with its own label.
  const ids = form.getAll("close").map(String).slice(0, 50);
  let closed: string[] = [];
  if (ids.length) {
    try {
      closed = await closeEarlier(db(), { messageId, ids, staffId: staff.id });
    } catch (e) {
      return { done: true, error: `Saved, but the earlier messages couldn't all be closed: ${e instanceof Error ? e.message : e}` };
    }
    closed.forEach(sendOn);
  }
  return { done: true, closed: closed.length };
}

/** Req6-R4: after a decision, send the message on to Slack and the CRM without making the manager wait. */
function sendOn(messageId: string) {
  revalidatePath(`/messages/${messageId}`);
  revalidatePath("/review");
  after(() => deliverSoon(db(), connectorsFromEnv(), messageId).catch((e) => console.error("sending on failed", e)));
}

/** Req4-R3: keep the CRM's value, or replace it with the message's. */
export async function resolveCrmConflict(form: FormData) {
  const staff = await requireManager();
  const messageId = String(form.get("messageId") ?? "");
  await resolveConflict(db(), connectorsFromEnv().crm, String(form.get("conflictId") ?? ""), staff.id,
    form.get("choice") === "replaced" ? "replaced" : "kept");
  revalidatePath(`/messages/${messageId}`);
  revalidatePath("/review");
}

/** Req4-R4: pick which of several matching CRM contacts this customer is. */
export async function chooseCrmContact(form: FormData) {
  await requireManager();
  const messageId = String(form.get("messageId") ?? "");
  await pickCrmContact(db(), messageId, String(form.get("contactId") ?? ""));
  sendOn(messageId);
}
