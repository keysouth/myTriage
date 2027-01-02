-- Ops-R3: the hourly self-test. The app sends itself a form message (source 'selftest')
-- and checks it is labeled by the AI within 10 minutes. Self-test messages never reach the
-- CRM, Slack's #urgent, the review queue, the message list or any customer's history.
alter table messages drop constraint messages_source_check;
alter table messages add constraint messages_source_check check (source in ('form', 'email', 'selftest'));

alter table alerts drop constraint alerts_kind_check;
alter table alerts add constraint alerts_kind_check
  check (kind in ('set_aside', 'crm_stuck', 'urgent_by_email', 'flood', 'selftest', 'selftest_ok'));
