-- Allow 'mailgun' as the provider that recorded an enquiry's email result (Mailgun primary, Resend fallback).
--
-- Apply this to staging and then production BEFORE setting MAILGUN_PRIMARY_ENABLED=true anywhere it points:
-- until then the CHECK below refuses 'mailgun', recording a Mailgun result fails and the row stays 'pending'.
-- How to apply: the same way as 20261209210146_private_dining_enquiries.sql (see docs/enquiry-storage.md):
--   * Supabase Dashboard -> SQL Editor -> paste this whole file -> Run. Or
--   * Supabase CLI: `npx supabase db push --remote=<ref>` (check `npx supabase db push --help` first).
--   Use one method per project, as for the first migration. A project set up in the SQL Editor needs
--   `npx supabase migration repair --status applied 20261210143227` before it is switched to the CLI.
--
-- The original column CHECK was declared inline, so Postgres named it <table>_<column>_check. 'formsubmit' and
-- 'postmark' stay allowed so any historic row remains valid. Running the file a second time changes nothing.
--
-- Rollback (only while no row has notification_provider = 'mailgun'; set MAILGUN_PRIMARY_ENABLED=false first):
--   alter table public.private_dining_enquiries
--     drop constraint if exists private_dining_enquiries_notification_provider_check;
--   alter table public.private_dining_enquiries
--     add constraint private_dining_enquiries_notification_provider_check
--     check (notification_provider in ('formsubmit', 'resend', 'postmark'));

alter table public.private_dining_enquiries
  drop constraint if exists private_dining_enquiries_notification_provider_check;

alter table public.private_dining_enquiries
  add constraint private_dining_enquiries_notification_provider_check
  check (notification_provider in ('mailgun', 'resend', 'formsubmit', 'postmark'));

comment on column public.private_dining_enquiries.notification_provider is
  'The provider whose attempt gave the recorded email result: mailgun (primary) or resend (fallback). formsubmit and postmark are allowed only for historic rows; null while pending.';
