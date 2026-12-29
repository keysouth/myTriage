// Accuracy test: labels the test messages with the real AI and scores them against Ray's labels.
// Usage: npm run eval            (the 10 tuning messages)
//        npm run eval -- held_back_v3   (the newest held-back messages: only for the final score)
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { score, type ExpectedLabel, type PredictedLabel } from "../lib/accuracy.ts";
import { DEFAULT_OPENAI_MODEL, openAIProvider } from "../lib/ai/openai.ts";
import { labelMessage } from "../lib/labeler.ts";
import { PROMPT_VERSION } from "../lib/prompt.ts";

const set = (process.argv[2] ?? "tune") as ExpectedLabel["set"];
if (!["tune", "held_back", "held_back_v2", "held_back_v3"].includes(set)) throw new Error("set must be tune or a held_back set");
const apiKey = process.env.OPENAI_API_KEY;
if (!apiKey) throw new Error("OPENAI_API_KEY is not set");

type Row = ExpectedLabel & { channel: string; subject: string; message: string; attachment: string | null };
const { messages } = JSON.parse(await readFile(new URL("../eval/messages.json", import.meta.url), "utf8")) as { messages: Row[] };
const rows = messages.filter((m) => m.set === set);
const provider = openAIProvider({ apiKey, model: process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL });

const results = await Promise.all(rows.map(async (m) => ({ m, d: await labelMessage(m, provider) })));
const predicted: PredictedLabel[] = results
  .filter(({ d }) => d.type)
  .map(({ m, d }) => ({ id: m.id, type: d.type!, urgency: d.urgency }));

for (const { m, d } of results) {
  const ok = (a: string | null, b: string) => (a === b ? " " : "✗");
  console.log(
    `${m.id} ${ok(d.type, m.type)} ${String(d.type).padEnd(9)} ${ok(d.urgency, m.urgency)} ${d.urgency.padEnd(10)}` +
      ` | expected ${m.type}/${m.urgency}${d.safety.length ? ` | safety: ${d.safety.map((s) => s.rule).join(", ")}` : ""}` +
      `${d.review.length ? ` | review: ${d.review.join(", ")}` : ""}\n     ${d.error ?? d.reason}`,
  );
}

const s = score(messages, predicted, set);
console.log(`\n${set}: ${s.count} messages, prompt ${PROMPT_VERSION}, model ${provider.model}`);
console.log(`Missed urgent: ${s.missedUrgent.length ? s.missedUrgent.join(", ") : "none"}`);
console.log(`False alarms: ${s.falseAlarms.length}${s.falseAlarms.length ? ` (${s.falseAlarms.join(", ")})` : ""}`);
console.log(`Type accuracy: ${(s.typeAccuracy * 100).toFixed(0)}%`);
console.log(s.passed ? "PASSED" : `FAILED: ${s.failures.join("; ")}`);

await mkdir(new URL("../eval/runs/", import.meta.url), { recursive: true });
const file = new URL(`../eval/runs/${new Date().toISOString().replace(/[:.]/g, "-")}-${set}.json`, import.meta.url);
await writeFile(file, JSON.stringify({ set, promptVersion: PROMPT_VERSION, model: provider.model, score: s, results: results.map(({ m, d }) => ({ id: m.id, ...d })) }, null, 2));
