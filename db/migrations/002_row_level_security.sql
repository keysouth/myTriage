-- The app connects directly as the table owner, which row-level security does
-- not restrict. Turning it on with no policies blocks every other role, such as
-- Supabase's web API keys, from reading or writing these tables.
alter table messages enable row level security;
alter table jobs enable row level security;
