# Cost per 1,000 messages (Ops-R5)

Measured 2027-01-02 with `npm run cost`: 96 real calls to OpenAI
(gpt-6-luna, prompt label-v7), counting the tokens OpenAI reported for each call.
Prices used: $0.10 per million input tokens, $0.50 per million output tokens
(OpenAI's list price for gpt-6-luna at the time of writing: check openai.com/api/pricing).

| Call | Calls measured | Input tokens (avg) | Output tokens (avg) | Cost per call |
|---|---|---|---|---|
| Label a message, new customer | 45 | 951 | 152 | $0.0002 |
| Label a message, returning customer (3 earlier messages) | 45 | 1,027 | 154 | $0.0002 |
| Read a scanned PDF or photo | 6 | 867 | 162 | $0.0002 |

**AI cost: about $0.18 per 1,000 messages**, assuming half come from returning customers
and 5% carry a scan or photo the AI has to read. Even if every message had a scan,
it would be about $0.34 per 1,000.

Messages over the flood limit (`FLOOD_LIMIT_PER_HOUR`) skip the AI, so a flood doesn't raise the bill.
The hourly self-test, if turned on (`SELF_TEST=on`), adds 24 labels a day, about $0.12 a month.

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
