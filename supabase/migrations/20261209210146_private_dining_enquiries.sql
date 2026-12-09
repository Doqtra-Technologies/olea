-- Private dining enquiries: every valid website enquiry is saved here BEFORE any email is sent.
-- The site's server writes rows with the secret key (role service_role); nothing else can reach them.
--
-- How to apply (staging first, then production; see docs/enquiry-storage.md):
--   * Supabase Dashboard -> SQL Editor -> paste this whole file -> Run. Or
--   * Supabase CLI: `npx supabase link --project-ref <ref>`, then `npx supabase db push`
--     (run `npx supabase db push --help` first: newer CLI versions target the linked project with --remote).
--   Use one method per project. Only the CLI records the file in supabase_migrations.schema_migrations;
--   if a project was set up through the SQL Editor, run `npx supabase migration repair --status applied
--   20261209210146` before switching it to the CLI.
--
-- Rollback (DELETES EVERY STORED ENQUIRY: export the table first if the data is needed):
--   drop function if exists public.claim_private_dining_enquiry_send(uuid);
--   drop table if exists public.private_dining_enquiries;
--   drop function if exists public.private_dining_enquiries_set_updated_at();

create table public.private_dining_enquiries (
  id uuid primary key default gen_random_uuid(),
  -- Created by the browser once per form fill and reused on retries, so a retry never makes a second row.
  submission_id uuid not null unique,
  created_at timestamptz not null default now(),
  -- Must match the options the route accepts (app/api/private-dining-enquiry/route.ts).
  booking_option text not null
    check (booking_option in ('Group booking', 'Semi-private dining', 'Private dining', 'Full restaurant hire')),
  event_date date not null,
  start_time time not null,
  guests integer not null check (guests between 1 and 500),
  event_type text not null check (event_type in ('On-Premise', 'Off-Premise')),
  first_name text not null,
  last_name text not null,
  email text not null,
  mobile text,
  message text,
  notification_status text not null default 'pending'
    check (notification_status in ('pending', 'sent', 'unconfirmed', 'failed')),
  notification_provider text check (notification_provider in ('formsubmit', 'resend', 'postmark')),
  correlation_id uuid,
  send_claimed_at timestamptz,
  notified_at timestamptz,
  team_status text not null default 'new'
    check (team_status in ('new', 'contacted', 'booked', 'declined', 'spam')),
  updated_at timestamptz not null default now()
);

comment on table public.private_dining_enquiries is
  'Private dining enquiries from the website, saved before the team email is sent. Personal data: see docs/enquiry-storage.md for retention.';
comment on column public.private_dining_enquiries.notification_status is
  'pending: no email result recorded yet; sent: a provider accepted the email; unconfirmed: the provider result is unknown (it may or may not have arrived; never re-sent automatically); failed: no provider accepted it.';
comment on column public.private_dining_enquiries.send_claimed_at is
  'When a request claimed the right to send this enquiry''s email. A claim older than 2 minutes on a pending row can be taken over by a retry.';
comment on column public.private_dining_enquiries.correlation_id is
  'Matches the correlationId in the server logs for the request that saved the row.';
comment on column public.private_dining_enquiries.notified_at is
  'When a provider accepted the email (notification_status = sent).';

create index private_dining_enquiries_created_at_idx
  on public.private_dining_enquiries (created_at desc);

-- "Needs attention": failed, unconfirmed, and pending rows (pending for over 5 minutes means the result was never recorded).
create index private_dining_enquiries_needs_attention_idx
  on public.private_dining_enquiries (notification_status)
  where notification_status <> 'sent';

create function public.private_dining_enquiries_set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger private_dining_enquiries_set_updated_at
  before update on public.private_dining_enquiries
  for each row execute function public.private_dining_enquiries_set_updated_at();

-- Exactly one request may send the email for a row. The UPDATE re-checks its WHERE clause after waiting for the
-- row lock, so when two requests claim at the same moment, the second sees the first's claim and updates nothing.
create function public.claim_private_dining_enquiry_send(p_id uuid)
returns boolean
language sql
volatile
security invoker
set search_path = ''
as $$
  with claimed as (
    update public.private_dining_enquiries
       set send_claimed_at = now()
     where id = p_id
       and notification_status = 'pending'
       and (send_claimed_at is null or send_claimed_at < now() - interval '2 minutes')
    returning id
  )
  select count(*) = 1 from claimed;
$$;

-- Access: server only. RLS is on with no policies, and only service_role has privileges (it bypasses RLS).
-- Revoking from service_role first makes the result the same whether or not the project auto-grants new tables.
-- No DELETE: rows are removed by the project owner in the SQL Editor (e.g. erasure requests, test clean-up).
alter table public.private_dining_enquiries enable row level security;
revoke all on table public.private_dining_enquiries from public, anon, authenticated, service_role;
grant select, insert, update on table public.private_dining_enquiries to service_role;

-- Postgres lets PUBLIC execute new functions by default.
revoke all on function public.claim_private_dining_enquiry_send(uuid) from public, anon, authenticated;
grant execute on function public.claim_private_dining_enquiry_send(uuid) to service_role;
revoke all on function public.private_dining_enquiries_set_updated_at() from public, anon, authenticated;

-- Let the Data API see the new table and function straight away.
notify pgrst, 'reload schema';
