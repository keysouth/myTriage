import type { LabelProvider, LabelRequest } from "./provider.ts";

export const DEFAULT_OPENAI_MODEL = "gpt-6-luna";

/** OpenAI Chat Completions with a strict JSON Schema answer. Uses fetch, no SDK. */
export function openAIProvider(opts: { apiKey: string; model?: string; timeoutMs?: number }): LabelProvider {
  const model = opts.model || DEFAULT_OPENAI_MODEL;
  return {
    model,
    async complete(req: LabelRequest) {
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${opts.apiKey}`, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: req.system },
            { role: "user", content: req.user },
          ],
          response_format: {
            type: "json_schema",
            json_schema: { name: "triage_label", strict: true, schema: req.schema },
          },
        }),
      });
      if (!res.ok) throw new Error(`OpenAI ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const body = (await res.json()) as { choices?: { message?: { content?: string; refusal?: string } }[] };
      const msg = body.choices?.[0]?.message;
      if (!msg?.content) throw new Error(`OpenAI returned no content${msg?.refusal ? `: ${msg.refusal}` : ""}`);
      return JSON.parse(msg.content);
    },
  };
}
