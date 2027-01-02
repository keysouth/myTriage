-- Milestone 3: customers (Req1-R4) and email threads (Req1-R5).

-- A customer of Quillmoor. HubSpot will hold the office's copy; this table is what the
-- app matches against, so history works even while the CRM is down.
create table customers (
  id          uuid primary key default gen_random_uuid(),
  name        text,
  created_at  timestamptz not null default now()
);

-- The phone numbers and email addresses a customer has written from. Not unique:
-- couples and property managers can share an email address.
create table customer_identities (
  customer_id uuid not null references customers (id),
  kind        text not null check (kind in ('phone', 'email')),
  -- Phones as digits only (US numbers without the leading 1); emails in lower case.
  value       text not null,
  created_at  timestamptz not null default now(),
  primary key (kind, value, customer_id)
);

alter table messages
  add column customer_id    uuid references customers (id),
  -- matched: one customer found. new: nobody found, so one was created.
  -- unclear: several customers fit; a person decides (Req1-R4).
  add column customer_match text check (customer_match in ('matched', 'new', 'unclear')),
  -- The earlier message this email replies to (Req1-R5).
  add column reply_to_id    uuid references messages (id);

create index messages_customer_idx on messages (customer_id, received_at desc);

alter table customers enable row level security;
alter table customer_identities enable row level security;
