import { z } from "zod";
import type { LabelProvider } from "./ai/provider.ts";
import { TYPES, URGENCIES, type MessageType, type Urgency } from "./labels.ts";
import { LABEL_SCHEMA, PROMPT_VERSION, SYSTEM_PROMPT, userPrompt, type LabelInput } from "./prompt.ts";
import { safetyCheck, type SafetyHit } from "./safety.ts";

const aiAnswer = z.object({
  type: z.enum(TYPES),
  urgency: z.enum(URGENCIES),
  reason: z.string().trim().min(1).max(400),
});

export type ReviewReason = "other" | "disagrees_with_safety_rules" | "invalid_result" | "ai_unavailable";

export interface Decision {
  type: MessageType | null;
  urgency: Urgency;
  reason: string;
  safety: SafetyHit[];
  /** Why a person must look at it. Empty means the agent would act alone (shadow mode reviews everything anyway). */
  review: ReviewReason[];
  /** What the AI said before the safety rules, kept for the accuracy test and audits. */
  ai: { type: MessageType; urgency: Urgency } | null;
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
  const safety = safetyCheck(`${input.subject ?? ""}\n${input.message}`);
  const safetyUrgent = safety.length > 0;
  const safetyNote = safety.map((h) => `${h.rule} ("${h.matched}")`).join(", ");
  const fallback = (review: ReviewReason, error?: string): Decision => ({
    type: null,
    urgency: safetyUrgent ? "Urgent" : "Non-urgent",
    reason: safetyUrgent ? `Safety rule: ${safetyNote}.` : "Not labeled by the AI.",
    safety, review: [review], ai: null, promptVersion: PROMPT_VERSION,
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
    promptVersion: PROMPT_VERSION, model: provider.model,
  };
}
