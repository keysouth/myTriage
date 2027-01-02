-- Milestone 1: every message is saved exactly as it arrived, then queued.
-- Plain Postgres only, so the same file runs on Supabase or Cloud SQL.

create table messages (
  id           uuid primary key default gen_random_uuid(),
  source       text not null check (source in ('form', 'email')),
  -- The sender's own ID for this message: the form's submission ID, or the
  -- email's Message-ID. Used to ignore a message that arrives twice.
  external_id  text not null,
  -- The request body exactly as received, before any parsing.
  raw_body     text not null,
  content_type text,
  received_at  timestamptz not null default now(),
  unique (source, external_id)
);

create index messages_received_at_idx on messages (received_at desc);

-- Work waiting to be done. Each message gets one 'process' job when it is saved.
create table jobs (
  id          bigint generated always as identity primary key,
  message_id  uuid not null references messages (id),
  kind        text not null default 'process',
  status      text not null default 'queued'
              check (status in ('queued', 'running', 'done', 'set_aside')),
  attempts    integer not null default 0,
  run_after   timestamptz not null default now(),
  last_error  text,
  created_at  timestamptz not null default now(),
  unique (message_id, kind)
);

create index jobs_ready_idx on jobs (run_after) where status = 'queued';
