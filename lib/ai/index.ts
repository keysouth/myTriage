import { openAIProvider, openAITextReader } from "./openai.ts";
import type { LabelProvider, TextReader } from "./provider.ts";

/**
 * The provider the app uses, or null when the AI is switched off (AI_ENABLED=off) or
 * has no key. With null, the safety rules label messages alone and send them to review.
 */
export function labelProvider(): LabelProvider | null {
  if (process.env.AI_ENABLED === "off") return null;
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null;
  return openAIProvider({ apiKey, model: process.env.OPENAI_MODEL });
}

/** What reads scanned PDFs and photos; null when the AI is off (those files then go to review). */
export function textReader(): TextReader | null {
  if (process.env.AI_ENABLED === "off") return null;
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null;
  return openAITextReader({ apiKey, model: process.env.OPENAI_MODEL });
}
