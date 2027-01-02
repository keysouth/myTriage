# myTriage

A request triage agent for Quillmoor Home Services, a made-up plumbing, heating and electrical company. All customers and messages are invented. See the GitHub issues for the backlog.

**Setting it up:** [docs/SETUP.md](docs/SETUP.md) covers the accounts, keys, both Slack channels, shadow mode and switching the agent off. Also: [failure drill](docs/failure-drill.md), [cost per 1,000 messages](docs/cost.md), [demo script](docs/DEMO.md).

## Milestone 1: Foundation

A form message arrives, is saved exactly as it arrived, is queued, and shows in a list.

- `app/contact`: the website form. Each filled-in form carries its own ID, so a double send is saved once.
- `app/api/intake/form`: checks the form, saves the raw body and queues a job in one database statement.
- `app/page.tsx`: the message list. Shown only in the test setup until staff sign-in exists.
- `db/migrations`: plain Postgres, so it runs on Supabase or Cloud SQL.

## Run it

```sh
npm install
cp .env.example .env         # set APP_ENV=test and the test DATABASE_URL (never commit it)
npm run migrate
npm run dev                  # http://localhost:3000
npm test                     # runs on an in-memory Postgres, no database needed
```

Test and live each have their own database and keys. A banner at the top of every page shows which setup is running. Never put real customer data or keys in this public repo.
