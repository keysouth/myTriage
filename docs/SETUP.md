# Setup guide

This guide sets up myTriage from nothing: the accounts, the keys, both Slack channels, shadow
mode, and how to switch the agent off. Follow it once for a **test** setup and again for
**live**. The two never share a database, keys, HubSpot account or Slack workspace.

myTriage reads each incoming customer request (website form or email) and labels it by type
and urgency. It then posts urgent ones to Slack, records everything in the CRM and puts anything
doubtful in front of the office manager. You need about an hour, plus the time DNS changes take.

> Quillmoor Home Services is a made-up company and every message in this repo is invented.
> Never commit keys or real customer data: the repository is public.

## 1. What you need

| Account | Used for | Plan |
|---|---|---|
| GitHub | The code, and the 5-minute schedule | Free |
| Vercel | Hosting the app | Hobby for testing; Pro for a client's live app |
| Supabase (or any Postgres 15+) | The database | Free for testing |
| OpenAI | Labeling messages and reading scans | Pay as you go (about $0.18 per 1,000 messages, see [cost.md](cost.md)) |
| Resend | Receiving email, sign-in links, alert emails | Free covers 3,000 emails a month |
| HubSpot | The CRM | Free CRM |
| Slack | The #urgent and #triage-alerts channels | Free |
| A domain you control | The email address customers write to | |

On your computer: Node 24 or later, and git.

## 2. Get the code

```sh
git clone https://github.com/keysouth/myTriage.git
cd myTriage
npm install
cp .env.example .env
```

`.env` holds every setting below. It is listed in `.gitignore`: never commit it. Each step says
which lines to fill in. For the hosted app you enter the same values in Vercel (step 9).

Set `APP_ENV=test` (or `live`). The app shows TEST or LIVE at the top of every page.

## 3. Database (Supabase)

1. Create a project at supabase.com. Choose a region near the office and save the database password.
2. Go to **Connect** and copy the **Transaction pooler** connection string. Put your password in it.
3. In `.env`: `DATABASE_URL=postgres://...`
4. Create the tables:
   ```sh
   npm run migrate
   ```
   Run this again after every update: it applies only the new files in `db/migrations`.

## 4. OpenAI

1. At platform.openai.com, create a project and an API key for it. Set a monthly budget limit on the project.
2. In `.env`: `OPENAI_API_KEY=sk-...`, `OPENAI_MODEL=gpt-6-luna`, `AI_ENABLED=on`.
3. Check the labeling accuracy against the test messages:
   ```sh
   npm run eval -- held_back_v3
   ```
   It should say "Missed urgent: none" and PASSED.

## 5. Email (Resend)

Customers write to any address at a domain you own, such as `help@requests.example.com`. A
subdomain is best, so the company's normal email is untouched.

1. At resend.com, go to **Domains**, add the subdomain and add the DNS records Resend shows
   (SPF and DKIM for sending, and the MX record for receiving). Resend's MX record must have the
   lowest priority number on that subdomain. Wait until Resend shows the domain as verified and
   receiving enabled.
2. Create an API key with full access. In `.env`: `RESEND_API_KEY=re_...`
3. In `.env`: `MAIL_FROM=myTriage <signin@requests.example.com>`, an address on the verified domain.
4. The webhook is set up after the app has an address (step 9).

The free plan counts sent and received email together: 100 a day and 3,000 a month.

## 6. CRM (HubSpot)

Use a separate HubSpot account for testing. Never point the test setup at a client's live CRM.

1. In HubSpot, go to **Settings → Integrations → Private Apps** (called *Legacy Apps* in newer
   accounts) and create an app named "myTriage".
2. Under **Scopes**, give it `crm.objects.contacts.read` and `crm.objects.contacts.write`. If a note
   later fails with a missing-scope error, add the scope the error names.
3. Copy the access token. In `.env`: `HUBSPOT_TOKEN=pat-...`

What the app does in HubSpot:
- Finds the contact by email or phone, or creates one.
- Adds one note per message and updates that note after a correction.
- Fills in empty fields.
- Never overwrites a field that already has a value: a different value waits for the office
  manager's choice.

Leave `HUBSPOT_TOKEN` empty to run without a CRM.

## 7. Slack: #urgent and #triage-alerts

The two channels have different jobs. Don't mix them:
- **#urgent** is for on-call staff. Each urgent customer message is posted there once.
- **#triage-alerts** is for whoever looks after the system. It gets system problems only:
  set-aside messages, CRM outages, floods from one sender, and failed self-tests (if turned on).

1. Create both channels in the workspace.
2. At api.slack.com/apps, **Create New App → From scratch**. Under **OAuth & Permissions**, add
   the bot scope `chat:write`, then **Install to Workspace**. Copy the **Bot User OAuth Token**
   (`xoxb-...`).
3. In each channel, type `/invite @your-app-name`.
4. Get each channel's ID: open the channel, click its name, and copy the ID at the bottom (it starts with C).
5. In `.env`: `SLACK_BOT_TOKEN=xoxb-...`, `SLACK_URGENT_CHANNEL=C...`, `SLACK_ALERTS_CHANNEL=C...`

If Slack is down or not set up, system alerts and urgent messages Slack refused go by email to
`ALERT_EMAIL` (comma-separated). If that's empty, they go to every active office manager.

## 8. Try it on your computer

```sh
npm run dev
```

Open http://localhost:3000/contact and send a message. To see it, you first need to sign in (step 10).

## 9. Put it online (Vercel)

1. At vercel.com, **Add New → Project** and import the GitHub repository.
2. Under **Environment Variables**, enter every line of your `.env`, with two changes:
   - `APP_URL` is the site's address, such as `https://mytriage.vercel.app`, with no trailing slash.
   - `CRON_SECRET` is a long random string: run `openssl rand -hex 32` and paste the result.
3. Deploy. Then open `APP_URL`. You should see the sign-in page with TEST or LIVE at the top.
4. **Resend webhook:** in Resend, go to **Webhooks → Add endpoint**. Set the URL to
   `APP_URL/api/intake/email` and tick the event `email.received`. Copy the signing secret
   (`whsec_...`) into Vercel as `RESEND_WEBHOOK_SECRET` and redeploy.
5. **The 5-minute schedule:** the file `.github/workflows/jobs.yml` calls `APP_URL/api/jobs/run`
   every 5 minutes. That call does three things:
   - retries anything that failed;
   - sends the alerts;
   - sends the hourly self-test, if `SELF_TEST=on` (it's off by default; see below).

   In the GitHub repository, go to **Settings → Secrets and variables → Actions**:
   - under **Variables**, add `APP_URL`;
   - under **Secrets**, add `CRON_SECRET`, with the same value as in Vercel.

   Then open **Actions → Run queued jobs → Run workflow** once, and check that it turns green.

   **Optional: the hourly self-test.** Set `SELF_TEST=on` in Vercel and redeploy. Once an hour
   the app then sends itself a test message through its own contact form. If the AI hasn't
   labeled it within 10 minutes, #triage-alerts hears about it (or the alert email, if Slack is
   down), and again when it passes. Test messages never reach the CRM, Slack or the review
   queue, and are deleted after 7 days. It costs about $0.12 a month in AI use.

   If the site itself goes down, this job fails and GitHub emails the repository owner. That is
   the alert for when the app has stopped entirely. GitHub may run a scheduled job a few minutes
   late. It also pauses schedules in a repository with no commits for 60 days; re-enable it under
   **Actions**.

## 10. Staff sign-in

Staff sign in with a link sent to their email. There are no passwords. Only invited addresses get a link.

```sh
npm run invite -- maya@quillmoor.example manager "Maya"
npm run invite -- sam@quillmoor.example viewer "Sam"
```

- A **manager** approves and corrects labels, and gets alert emails when Slack is down.
- A **viewer** can only look.

To remove someone, run this in the Supabase SQL editor:
`update staff set active = false where email = '...';`

For the live setup, run `npm run invite` with `.env` pointing at the live database.

## 11. Shadow mode (the trial)

With `SHADOW_MODE=on`, every message waits in the review queue until the office manager approves
or corrects it, and nothing goes to the CRM before that. The one exception: a message a safety
rule marks urgent (gas, carbon monoxide, flooding, no heat, sparking) is posted to #urgent at once,
marked *Unreviewed*. The bar at the top of the app says when shadow mode is on.

Start every new setup in shadow mode. Turn it off (`SHADOW_MODE=off` in Vercel, then redeploy)
only when both of these hold:
- `npm run eval -- held_back_v3` passes;
- the decision log shows the office manager rarely corrects the AI.

With shadow mode off, the agent acts alone on clear messages. Only doubtful ones go to review.

## 12. Switching the agent off

| To stop… | Do this in Vercel, then redeploy |
|---|---|
| The AI (for cost, or if it misbehaves) | `AI_ENABLED=off`. The safety rules still label messages, urgent ones still post, and everything waits for review. Nothing is lost. |
| The agent acting alone | `SHADOW_MODE=on`. Everything waits for review. |
| Posts to Slack | Empty `SLACK_BOT_TOKEN`. |
| Writes to HubSpot | Empty `HUBSPOT_TOKEN`. Records wait, and are written once it's back. |
| Email intake | In Resend, disable the webhook. Emails aren't fetched while it's off. |
| Everything | Pause the Vercel project, and disable the GitHub workflow under **Actions**. |

## 13. Check it works

- **Failure drill:** `npm run drill`, against the **test** setup only. It switches off the AI,
  HubSpot and Slack one at a time and checks that no message is lost and an alert arrives. It writes
  [failure-drill.md](failure-drill.md).
- **Cost:** `npm run cost -- scan.pdf photo.jpg` measures the AI cost and writes [cost.md](cost.md).
- **Tests:** `npm test` runs on an in-memory database and needs no accounts.

## Settings reference

| Setting | Meaning |
|---|---|
| `APP_ENV` | `test` or `live`, shown on every page |
| `DATABASE_URL` | This setup's own Postgres |
| `OPENAI_API_KEY`, `OPENAI_MODEL`, `AI_ENABLED` | The AI. `AI_ENABLED=off` uses the safety rules alone |
| `CRON_SECRET` | Protects `/api/jobs/run`, and marks the app's own self-test messages |
| `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `MAIL_FROM` | Email in and out |
| `APP_URL` | The app's address, used in links |
| `SHADOW_MODE` | `on`: everything is reviewed |
| `HUBSPOT_TOKEN` | The CRM. Empty: no CRM writes |
| `SLACK_BOT_TOKEN`, `SLACK_URGENT_CHANNEL`, `SLACK_ALERTS_CHANNEL` | Slack |
| `ALERT_EMAIL` | Who gets alert emails. Empty: all active managers |
| `SELF_TEST` | `on`: the hourly self-test runs. Default off |
| `FLOOD_LIMIT_PER_HOUR` | Messages one sender may send in an hour before the rest skip the AI and wait for review (default 10) |
