-- Milestone 4: system alerts (Req1-R7, Req4-R6, Req5-R5) and the flood limit (Req1-R8).

-- Each alert is sent once: the key names what it is about, such as "set_aside:<message id>".
-- A row is claimed before sending; if no way of sending worked, it is removed so the
-- next run tries again.
create table alerts (
  id          bigint generated always as identity primary key,
  key         text not null unique,
  kind        text not null check (kind in ('set_aside', 'crm_stuck', 'urgent_by_email', 'flood')),
  message_id  uuid references messages (id),
  subject     text not null,
  body        text not null,
  -- slack: posted to #triage-alerts. email: emailed to the office manager.
  via         text check (via in ('slack', 'email')),
  error       text,
  created_at  timestamptz not null default now()
);

alter table alerts enable row level security;
