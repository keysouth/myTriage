import { z } from "zod";
import type { LabelProvider } from "./ai/provider.ts";
import { TYPES, URGENCIES, type MessageType, type Urgency } from "./labels.ts";
import { LABEL_SCHEMA, PROMPT_VERSION, SYSTEM_PROMPT, userPrompt, type LabelInput } from "./prompt.ts";
import { safetyCheck, type SafetyHit } from "./safety.ts";

const aiAnswer = z.object({
  type: z.enum(TYPES),
  urgency: z.enum(URGENCIES),
  reason: z.string().trim().min(1).max(400),
  name: z.string().nullable(),
  phone: z.string().nullable(),
  address: z.string().nullable(),
  problem: z.string().nullable(),
});

export interface Contact {
  name: string | null;
  phone: string | null;
  address: string | null;
  problem: string | null;
}

const NO_CONTACT: Contact = { name: null, phone: null, address: null, problem: null };
const squash = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Code checks the AI's contact details (Req2-R4: "never guessed"). Name, phone and
 * address must appear in the message as written; a phone must have 7 to 15 digits.
 * Anything that fails is left blank.
 */
export function checkContact(c: Contact, text: string): Contact {
  const hay = ` ${squash(text)} `;
  const found = (v: string | null) => {
    const t = v?.trim();
    return t && squash(t) && hay.includes(` ${squash(t)} `) ? t : null;
  };
  const phone = found(c.phone);
  const digits = phone?.replace(/\D/g, "") ?? "";
  const problem = c.problem?.trim().slice(0, 300) || null;
  return {
    name: found(c.name),
    phone: digits.length >= 7 && digits.length <= 15 ? phone : null,
    address: found(c.address),
    problem,
  };
}

export type ReviewReason =
  | "other" | "disagrees_with_safety_rules" | "invalid_result" | "ai_unavailable"
  /** Several customers fit the sender (Req1-R4); added by the worker. */
  | "customer_unclear"
  /** Past the hourly limit for one sender: the AI was not called (Req1-R8); added by the worker. */
  | "flood"
  /** An attached file couldn't be read, such as a scanned PDF (Req2-R5); added by the worker. */
  | "attachment_unreadable";

export interface Decision {
  type: MessageType | null;
  urgency: Urgency;
  reason: string;
  safety: SafetyHit[];
  /** Why a person must look at it. Empty means the agent would act alone (shadow mode reviews everything anyway). */
  review: ReviewReason[];
  /** What the AI said before the safety rules, kept for the accuracy test and audits. */
  ai: { type: MessageType; urgency: Urgency } | null;
  /** Pulled from the message text by the AI and checked by code. Blank when not found. */
  contact: Contact;
  promptVersion: string;
  model: string | null;
  error?: string;
}

/**
 * One message in, one decision out. The safety rules run first and can raise urgency
 * but never lower it. If the AI fails or is switched off (provider null), the safety
 * rules label the message alone and it goes to review.
 */
export async function labelMessage(
  input: Omit<LabelInput, "safetyRules">,
  provider: LabelProvider | null,
): Promise<Decision> {
  // Everything the customer sent: the safety rules and the contact check read all of it.
  const sent = `${input.subject ?? ""}\n${input.message}\n${input.attachment ?? ""}`;
  const safety = safetyCheck(sent);
  const safetyUrgent = safety.length > 0;
  const safetyNote = safety.map((h) => `${h.rule} ("${h.matched}")`).join(", ");
  const fallback = (review: ReviewReason, error?: string): Decision => ({
    type: null,
    urgency: safetyUrgent ? "Urgent" : "Non-urgent",
    reason: safetyUrgent ? `Safety rule: ${safetyNote}.` : "Not labeled by the AI.",
    safety, review: [review], ai: null, contact: NO_CONTACT, promptVersion: PROMPT_VERSION,
    model: provider?.model ?? null, error,
  });

  if (!provider) return fallback("ai_unavailable");

  let raw: unknown;
  try {
    raw = await provider.complete({
      system: SYSTEM_PROMPT,
      user: userPrompt({ ...input, safetyRules: safety.map((h) => h.rule) }),
      schema: LABEL_SCHEMA,
    });
  } catch (e) {
    return fallback("ai_unavailable", e instanceof Error ? e.message : String(e));
  }

  const parsed = aiAnswer.safeParse(raw);
  if (!parsed.success) return fallback("invalid_result", parsed.error.message);

  const ai = parsed.data;
  const review: ReviewReason[] = [];
  if (ai.type === "Other") review.push("other");
  if (safetyUrgent && ai.urgency !== "Urgent") review.push("disagrees_with_safety_rules");

  return {
    type: ai.type,
    urgency: safetyUrgent ? "Urgent" : ai.urgency,
    reason: safetyUrgent && ai.urgency !== "Urgent" ? `Safety rule: ${safetyNote}. AI said: ${ai.reason}` : ai.reason,
    safety, review, ai: { type: ai.type, urgency: ai.urgency },
    contact: checkContact(ai, sent),
    promptVersion: PROMPT_VERSION, model: provider.model,
  };
}
