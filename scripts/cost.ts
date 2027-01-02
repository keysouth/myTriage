// Ops-R5: measures what the AI costs per 1,000 messages, from real calls. Labels every test
// message twice (as a new customer, and as a returning one with 3 earlier messages), reads a
// scanned PDF and a photo a few times, and adds up the tokens OpenAI reports for each call.
//
//   npm run cost -- <scanned.pdf> <photo.jpg>     (writes docs/cost.md)
//
// Prices are per million tokens; set PRICE_IN / PRICE_OUT if OpenAI's pricing page differs.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { DEFAULT_OPENAI_MODEL, openAIProvider, openAITextReader } from "../lib/ai/openai.ts";
import { labelMessage } from "../lib/labeler.ts";
import { PROMPT_VERSION, type HistoryItem } from "../lib/prompt.ts";

const PRICE_IN = Number(process.env.PRICE_IN ?? 0.10);
const PRICE_OUT = Number(process.env.PRICE_OUT ?? 0.50);
/** Share of messages assumed to carry a scan or photo the AI must read. */
const SCAN_SHARE = Number(process.env.SCAN_SHARE ?? 0.05);
const [scanPath, photoPath] = process.argv.slice(2);
const apiKey = process.env.OPENAI_API_KEY;
if (!apiKey || !scanPath || !photoPath) throw new Error("Usage: npm run cost -- <scanned.pdf> <photo.jpg> (needs OPENAI_API_KEY)");
const model = process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL;

// Tally the usage OpenAI reports on every response, without changing the app's code.
type Use = { input: number; output: number };
let calls: Use[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const res = await realFetch(url, init);
  if (String(url).startsWith("https://api.openai.com/")) {
    const body = await res.clone().json().catch(() => null) as { usage?: { prompt_tokens: number; completion_tokens: number } } | null;
    if (body?.usage) calls.push({ input: body.usage.prompt_tokens, output: body.usage.completion_tokens });
  }
  return res;
}) as typeof fetch;

const take = () => { const c = calls; calls = []; return c; };
const avg = (c: Use[]) => ({ input: c.reduce((s, u) => s + u.input, 0) / c.length, output: c.reduce((s, u) => s + u.output, 0) / c.length, n: c.length });
const dollars = (u: { input: number; output: number }) => (u.input * PRICE_IN + u.output * PRICE_OUT) / 1e6;

type Row = { id: string; channel: string; subject: string; message: string; attachment: string | null };
const { messages } = JSON.parse(await readFile(new URL("../eval/messages.json", import.meta.url), "utf8")) as { messages: Row[] };
const provider = openAIProvider({ apiKey, model });
const reader = openAITextReader({ apiKey, model });
const history: HistoryItem[] = [
  { receivedAt: new Date(Date.now() - 20 * 864e5), channel: "email", type: "Repair", urgency: "Non-urgent", problem: "Kitchen sink drains slowly" },
  { receivedAt: new Date(Date.now() - 95 * 864e5), channel: "form", type: "Quote", urgency: "Non-urgent", problem: "Quote for a new water heater" },
  { receivedAt: new Date(Date.now() - 200 * 864e5), channel: "form", type: "Billing", urgency: "Non-urgent", problem: "Question about an invoice" },
];

for (const m of messages) await labelMessage(m, provider);
const fresh = avg(take());
for (const m of messages) await labelMessage({ ...m, history }, provider);
const returning = avg(take());
const files = [
  { bytes: await readFile(scanPath), contentType: "application/pdf", filename: "scan.pdf" },
  { bytes: await readFile(photoPath), contentType: "image/jpeg", filename: "photo.jpg" },
];
for (let i = 0; i < 3; i++) for (const f of files) await reader.read({ bytes: new Uint8Array(f.bytes), contentType: f.contentType, filename: f.filename });
const scans = avg(take());

// A typical mix: half new customers, half returning; SCAN_SHARE of messages carry a scan.
const label = { input: (fresh.input + returning.input) / 2, output: (fresh.output + returning.output) / 2 };
const perMessage = dollars(label) + SCAN_SHARE * dollars(scans);
const per1000 = perMessage * 1000;
const money = (d: number) => (d < 0.01 ? `$${d.toFixed(4)}` : `$${d.toFixed(2)}`);
const r = (n: number) => Math.round(n).toLocaleString("en-US");

await mkdir("docs", { recursive: true });
await writeFile("docs/cost.md", `# Cost per 1,000 messages (Ops-R5)

Measured ${new Date().toISOString().slice(0, 10)} with \`npm run cost\`: ${fresh.n + returning.n + scans.n} real calls to OpenAI
(${model}, prompt ${PROMPT_VERSION}), counting the tokens OpenAI reported for each call.
Prices used: $${PRICE_IN.toFixed(2)} per million input tokens, $${PRICE_OUT.toFixed(2)} per million output tokens
(OpenAI's list price for ${model} at the time of writing: check openai.com/api/pricing).

| Call | Calls measured | Input tokens (avg) | Output tokens (avg) | Cost per call |
|---|---|---|---|---|
| Label a message, new customer | ${fresh.n} | ${r(fresh.input)} | ${r(fresh.output)} | ${money(dollars(fresh))} |
| Label a message, returning customer (3 earlier messages) | ${returning.n} | ${r(returning.input)} | ${r(returning.output)} | ${money(dollars(returning))} |
| Read a scanned PDF or photo | ${scans.n} | ${r(scans.input)} | ${r(scans.output)} | ${money(dollars(scans))} |

**AI cost: about ${money(per1000)} per 1,000 messages**, assuming half come from returning customers
and ${Math.round(SCAN_SHARE * 100)}% carry a scan or photo the AI has to read. Even if every message had a scan,
it would be about ${money((dollars(label) + dollars(scans)) * 1000)} per 1,000.

Messages over the flood limit (\`FLOOD_LIMIT_PER_HOUR\`) skip the AI, so a flood doesn't raise the bill.
The hourly self-test, if turned on (\`SELF_TEST=on\`), adds 24 labels a day, about ${money(dollars(fresh) * 24 * 30)} a month.

## The other services

These are monthly plans rather than a cost per message. A small office fits the free or
lowest tiers; check each provider's current prices before quoting a client.

| Service | What it's used for | What sets the plan |
|---|---|---|
| Resend | Receiving email, sign-in links, alert emails | The free plan counts emails sent and received: 100 a day, 3,000 a month. Past that, a paid plan. |
| Supabase | The database | Free plan pauses after a week without use; a paid plan for a live client. |
| Vercel | Hosting the app | The Hobby plan is for non-commercial use; a client's live app needs Pro. |
| HubSpot | The CRM | The free CRM covers contacts and notes. |
| Slack | #urgent and #triage-alerts | The free plan works; it keeps 90 days of history. |
| GitHub Actions | Calls the app every 5 minutes | Free for a public repository. |
`);
console.log(`Label: new ${r(fresh.input)}/${r(fresh.output)} tokens, returning ${r(returning.input)}/${r(returning.output)}; scan ${r(scans.input)}/${r(scans.output)}`);
console.log(`AI cost per 1,000 messages: ${money(per1000)} → docs/cost.md`);
