-- Milestone 3: sending messages on to the CRM (Req4) and Slack (Req5), once each.

-- Req4 step 6: the customer's HubSpot contact, saved so later messages skip the search.
alter table customers add column crm_id text;

-- One row per message and place it goes ('crm' or 'slack'). The unique key is what makes
-- each write happen once (Req4-R5, Req5-R4): a retry or a correction updates what was
-- already sent, using remote_id, instead of sending again.
create table deliveries (
  id          bigint generated always as identity primary key,
  message_id  uuid not null references messages (id),
  target      text not null check (target in ('crm', 'slack')),
  -- queued: waiting to run. done: up to date. held: a person must act (see hold_reason).
  -- skipped: not sent on purpose (see last_error).
  status      text not null default 'queued'
              check (status in ('queued', 'running', 'done', 'held', 'skipped')),
  -- crm_unclear: several CRM contacts fit (Req4-R4).
  hold_reason text check (hold_reason in ('crm_unclear')),
  -- For crm_unclear: the contacts that fit, so the manager can pick one.
  detail      jsonb,
  attempts    int not null default 0,
  run_after   timestamptz not null default now(),
  locked_at   timestamptz,
  -- Bumped each time the message needs sending again, so a run that started earlier
  -- doesn't mark newer work as done.
  version     int not null default 1,
  -- The CRM note ID, or the Slack channel and message timestamp ("C123:1700000000.000100").
  remote_id   text,
  -- A short record of what was last sent, to skip updates that change nothing.
  sent        jsonb,
  last_error  text,
  first_failed_at timestamptz,
  updated_at  timestamptz not null default now(),
  unique (message_id, target)
);
create index deliveries_ready_idx on deliveries (run_after) where status = 'queued';

-- Req4-R3: a value in the message that differs from what staff typed in the CRM. The CRM
-- keeps its value until the manager chooses.
create table crm_conflicts (
  id            bigint generated always as identity primary key,
  message_id    uuid not null references messages (id),
  crm_id        text not null,
  field         text not null check (field in ('name', 'email', 'phone', 'address')),
  crm_value     text not null,
  message_value text not null,
  -- null while waiting; kept: the CRM value stays; replaced: the message's value was written.
  resolution    text check (resolution in ('kept', 'replaced')),
  resolved_by   uuid references staff (id),
  resolved_at   timestamptz,
  created_at    timestamptz not null default now(),
  unique (message_id, field)
);

alter table deliveries enable row level security;
alter table crm_conflicts enable row level security;
