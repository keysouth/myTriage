-- Milestone 2: every label decision is kept, with the prompt version and model behind it.
-- A message can have several rows (a retry, a new prompt version); the newest is current.

create table labels (
  id              bigint generated always as identity primary key,
  message_id      uuid not null references messages (id),
  -- Null when the AI could not label it; the safety rules still set urgency.
  type            text check (type in ('Repair', 'Quote', 'Billing', 'Complaint', 'Other')),
  urgency         text not null check (urgency in ('Urgent', 'Non-urgent')),
  reason          text not null,
  -- Safety rules that fired: [{"rule": "gas", "matched": "gas smell"}].
  safety          jsonb not null default '[]',
  -- Why a person must look at it: other, disagrees_with_safety_rules, invalid_result, ai_unavailable.
  review          text[] not null default '{}',
  -- What the AI said before the safety rules.
  ai_type         text,
  ai_urgency      text,
  -- Contact details: the form's own fields first, else what the AI found in the message.
  contact_name    text,
  contact_email   text,
  contact_phone   text,
  contact_address text,
  problem         text,
  prompt_version  text not null,
  model           text,
  error           text,
  created_at      timestamptz not null default now()
);

create index labels_message_idx on labels (message_id, created_at desc);

alter table labels enable row level security;

-- When a worker took the job, so a job stuck in 'running' after a crash can be taken again.
alter table jobs add column locked_at timestamptz;
