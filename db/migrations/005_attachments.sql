-- Milestone 3: email attachments, stored with the message (Req1-R2) and read by code (Req2-R4, Req2-R5).
-- Files live in Postgres so the app stays portable; the size cap keeps that reasonable.
create table attachments (
  id            uuid primary key default gen_random_uuid(),
  message_id    uuid not null references messages (id),
  -- Resend's ID for the attachment, so a retry doesn't store it twice.
  external_id   text not null,
  filename      text,
  content_type  text not null,
  size          integer,
  -- The file itself. Null when it was over the size cap.
  content       bytea,
  -- Text read from the file by code. Null when none could be read.
  text          text,
  read_status   text not null check (read_status in ('read', 'no_text', 'unsupported', 'too_large', 'failed')),
  created_at    timestamptz not null default now(),
  unique (message_id, external_id)
);

alter table attachments enable row level security;
