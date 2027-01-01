-- Milestone 3: staff sign-in (Req7-R2), the review queue (Req6) and the decision log (Req7-R6).

-- Invited staff. Only these people can sign in. manager: can approve and correct; viewer: can look.
create table staff (
  id          uuid primary key default gen_random_uuid(),
  email       text not null unique check (email = lower(email)),
  name        text,
  role        text not null check (role in ('manager', 'viewer')),
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

-- One-time sign-in links. Only a hash of the token is kept, so a database leak can't be used to sign in.
create table login_tokens (
  token_hash  text primary key,
  staff_id    uuid not null references staff (id),
  expires_at  timestamptz not null,
  used_at     timestamptz
);

-- Signed-in browsers. The cookie holds a random ID; only its hash is kept here.
create table sessions (
  id_hash     text primary key,
  staff_id    uuid not null references staff (id),
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now()
);

-- Whether a label needs a person: it had review reasons, or shadow mode was on (Req6-R5).
alter table labels add column needs_review boolean not null default false;
update labels set needs_review = true where cardinality(review) > 0;

-- Req7-R6: every approval and correction. Rows are only ever added.
create table decisions (
  id          bigint generated always as identity primary key,
  message_id  uuid not null references messages (id),
  -- The label the person looked at (null when the message was never labeled).
  label_id    bigint references labels (id),
  action      text not null check (action in ('approve', 'correct')),
  type        text check (type in ('Repair', 'Quote', 'Billing', 'Complaint', 'Other')),
  urgency     text not null check (urgency in ('Urgent', 'Non-urgent')),
  note        text,
  staff_id    uuid not null references staff (id),
  created_at  timestamptz not null default now()
);
create index decisions_message_idx on decisions (message_id, created_at desc);

-- Nothing in the log is deleted or overwritten, even by the app.
create function decisions_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'the decision log is append-only';
end $$;
create trigger decisions_no_change before update or delete on decisions
  for each row execute function decisions_append_only();

alter table staff enable row level security;
alter table login_tokens enable row level security;
alter table sessions enable row level security;
alter table decisions enable row level security;
