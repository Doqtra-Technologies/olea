# Private dining enquiries: stored first, then emailed

Every valid private dining enquiry is saved to Supabase (Postgres) **before** any email is
attempted. The customer sees the thank-you page only after the enquiry is stored. The team
email then goes out through Mailgun, with Resend as the fallback (see
[enquiry-email.md](enquiry-email.md)), and its result is recorded on the stored row. There are
deliberately **no team alerts** (no Slack, SMS, webhook or alert email): a failed or uncertain
email is only flagged on the row.
Someone has to look at the "Needs attention" list, using the SQL below, until the staff dashboard
([admin-dashboard-proposal.md](admin-dashboard-proposal.md)) exists.

## Flow

```
browser form ──POST /api/private-dining-enquiry──▶ route
  1. parse and validate (400 with fieldErrors; an invalid submissionId is also a 400)
  2. honeypot filled  → 200 "received", nothing stored or sent
  3. rate limit (5 per 10 min per IP, per server instance) → 429, nothing stored
  4. save: INSERT … ON CONFLICT (submission_id) DO NOTHING
       failed                → 503 ENQUIRY_NOT_SAVED, no email ("We couldn't save your enquiry. Please call us.")
       insert timed out / lost connection / 5xx → one quick read by submission_id; row found → continue
       duplicate submission  → read the stored row (see "Retries and duplicates")
  5. claim: claim_private_dining_enquiry_send(id) – exactly one request may send each enquiry
  6. email: Mailgun first (only if MAILGUN_PRIMARY_ENABLED=true and Mailgun is configured), Resend second
  7. record the result: notification_status, notification_provider, notified_at
  8. 200 "Thank you. Your enquiry has been received." – whatever the email result
```

| Mailgun (primary) | Resend (secondary) tried? | Resend result | `notification_status` (provider) |
| --- | --- | --- | --- |
| accepted (2xx with an `id`) | No | – | `sent` (`mailgun`) |
| unknown: timeout, network error, 5xx, 408/409, redirect, no `id` | **No**: the email may have arrived; never re-sent automatically | – | `unconfirmed` (`mailgun`) |
| off, not configured, or rejected (other 4xx) | Yes | accepted | `sent` (`resend`) |
| off, not configured, or rejected (other 4xx) | Yes | unknown: timeout, 5xx, malformed | `unconfirmed` (`resend`) |
| off, not configured, or rejected (other 4xx) | Yes | rejected (4xx) | `failed` (`resend`) |
| off, not configured, or rejected (other 4xx) | No `RESEND_API_KEY` | unavailable | `failed` (`resend`) |
| any, but the result can't be recorded | – | – | stays `pending` |

Recording `mailgun` needs the migration `20261210143227_notification_provider_mailgun.sql` (see
[Database and migrations](#database-and-migrations)). Without it every Mailgun result fails to record
and the row stays `pending`.

`pending` older than 5 minutes means the result was never recorded (the request crashed, or
writing the status failed). Treat it like `unconfirmed`: check the booking inbox before contacting
the customer.

## Retries and duplicates

- The form creates a `submissionId` (UUID v4) per enquiry. A retry after an error resends the same
  ID only when every field is unchanged since the last attempt; if the customer changes any field
  (even back to an earlier value), the next attempt is a new enquiry with a new ID. That way a stored
  row and its email always hold the values sent with that ID. After a successful save the next
  enquiry gets a new ID.
  Pages loaded before this change send none; the server then makes one (no deduplication for
  those requests).
- `submission_id` is unique, so a retry never creates a second row.
- Before sending, a request must **claim** the row: `send_claimed_at = now()` only where the row
  is still `pending` and unclaimed, or claimed over 2 minutes ago. The `UPDATE` re-checks its
  condition after waiting for the row lock, so of two simultaneous claims exactly one wins
  (verified with 20 concurrent sessions on Postgres 17).

| Duplicate request finds the row… | Response | Email? |
| --- | --- | --- |
| `sent`, `unconfirmed` or `failed` | 200 | No |
| `pending`, claimed under 2 minutes ago (the first request is still sending) | 200 | No |
| `pending`, unclaimed, or claimed over 2 minutes ago | 200 | Claims it and sends now |

The claim is also what makes the insert-timeout recovery safe. When an insert succeeds but its
answer is lost, the quick read finds the unclaimed row and that request sends it. If the read
also fails, the customer gets the 503 and their retry finds the row instead.

Known edges:
- If the claim call itself fails right after a successful save, nothing is sent and the row stays
  `pending`. It shows under "Needs attention" after 5 minutes, but the customer saw success and
  won't retry.
- If a request sent the email but could not record it, a retry over 2 minutes later re-claims
  the `pending` row and sends again: a possible duplicate email, never a lost one.
- If the customer edits the form after an error and the first attempt had in fact been saved (the
  connection was lost after the save), the edited enquiry is a second row with its own email. Both
  are stored; neither email differs from its row.

## Time budget

`maxDuration` is 30 seconds. Every Supabase call has its own deadline (`lib/enquiry-store.ts`):

| Step | Deadline |
| --- | --- |
| Insert | 4 s |
| Read after a conflict or a failed insert (at most one per request) | 2 s |
| Claim | 2 s |
| Mailgun, then Resend | 8 s + 8 s |
| Record the result | 2.5 s |
| **Worst case** | **26.5 s** |

The worst case is an insert that times out, a recovery read, a claim, Mailgun rejecting just
under 8 s, Resend timing out and the status update timing out. A normal request takes well under
a second plus the email call.

## Environment variables

Server-side only; none may have a `NEXT_PUBLIC_` prefix.

| Variable | Production | Preview / staging | Local |
| --- | --- | --- | --- |
| `SUPABASE_URL` | production project (London) | `olea-staging` project | `olea-staging` |
| `SUPABASE_SECRET_KEY` | production secret key (`sb_secret_…`) | staging secret key | staging secret key |
| `ENQUIRY_FAULT` | never set (ignored anyway) | optional, for tests | optional, for tests |
| `CRON_SECRET` | random secret; Vercel sends it to the daily keepalive | its own random secret (crons don't run on Preview) | only to call the keepalive by hand |

Never point Preview or a laptop at the production project. The publishable key is not used by the
enquiry path at all. A secret key bypasses Row Level Security; it lives only in server
environment variables.

Local E2E tooling may also keep `SUPABASE_PUBLISHABLE_KEY` (for checking that anonymous access is
refused) and `STAGING_DATABASE_URL` in `.env.local`. The app doesn't read either.

## Database and migrations

Schema, in order:

1. `supabase/migrations/20261209210146_private_dining_enquiries.sql`: table, CHECKs, indexes, `updated_at`
   trigger, claim function, grants. Already applied; never edit it.
2. `supabase/migrations/20261210143227_notification_provider_mailgun.sql`: lets
   `notification_provider` be `mailgun` (as well as `resend`, and `formsubmit`/`postmark` for historic
   rows). Safe to run twice.

`lib/database.types.ts` mirrors the schema for TypeScript; update both together.

> **Apply `20261210143227_notification_provider_mailgun.sql` to staging and production before setting
> `MAILGUN_PRIMARY_ENABLED=true` in the matching Vercel environment** (staging before Preview, production
> before Production). Otherwise recording a Mailgun result fails and rows stay `pending`. The email is
> still sent, but every enquiry then looks like it needs attention.

Apply each migration to staging first, then production:

1. **SQL Editor**: open the project, paste the whole migration file, Run. Or
2. **CLI** (v3): `npx supabase db push --remote=<ref>`. Without `--remote`, CLI v3 pushes to a
   local database. It asks for the database password, or takes `--password`. Check
   `npx supabase db push --help` for your CLI version first. The CLI keeps local state, including
   the linked project ref, in `supabase/.temp/` (gitignored).

Use one method per project. Only the CLI records applied files (in
`supabase_migrations.schema_migrations`); to move a project that was set up in the SQL Editor
over to the CLI, run `npx supabase migration repair --status applied <version>` first for each migration
already applied there (`20261209210146`, and `20261210143227` once applied).

Check after applying, in the SQL Editor or with `npx supabase db query --remote=<ref> --read-only`:

```sql
-- After 20261210143227: expect 'mailgun', 'resend', 'formsubmit', 'postmark' in the definition
select pg_get_constraintdef(oid) from pg_constraint
 where conname = 'private_dining_enquiries_notification_provider_check';
```

```sql
select r.role, string_agg(p.priv, ', ' order by p.priv) as privileges
  from (values ('anon'), ('authenticated'), ('service_role')) r(role)
 cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) p(priv)
 where has_table_privilege(r.role, 'public.private_dining_enquiries', p.priv)
 group by r.role;
-- expect one row: service_role | INSERT, SELECT, UPDATE
```

(Don't rely on `information_schema.role_table_grants`: it only lists grants made by or to a role
the querying user belongs to, so under the CLI's read-only role it shows nothing.)

Access model: RLS is enabled with no policies, and only `service_role` has privileges: SELECT,
INSERT and UPDATE, with no DELETE. `anon` and `authenticated` have none, so the publishable key and
signed-in users get nothing through the Data API. The claim function is executable by
`service_role` only.

## Finding enquiries whose email failed

Until the dashboard exists, in the Supabase SQL Editor:

```sql
-- Needs attention: failed, unconfirmed, or pending for over 5 minutes
select created_at, first_name, last_name, email, mobile, booking_option, event_date, start_time, guests,
       notification_status, notification_provider, team_status, id
  from public.private_dining_enquiries
 where notification_status in ('failed', 'unconfirmed')
    or (notification_status = 'pending' and created_at < now() - interval '5 minutes')
 order by created_at desc;
```

Add `and team_status = 'new'` to hide ones already handled. To mark one handled:
`update public.private_dining_enquiries set team_status = 'contacted' where id = '<id>';`.
For `unconfirmed` and old `pending` rows, check the booking inbox (and spam) first: the email may
have arrived.

Server logs (Vercel) carry a `correlationId` that matches the row's `correlation_id`. Events:
`enquiry_received`, `enquiry_store` (`save`, `insert`, `read`, `claim`, `mark`) and
`enquiry_email`. Logs never contain names, contact details, messages, rows, provider response
bodies or database error text, only codes and statuses.

## Fault injection and the staging checklist

`ENQUIRY_FAULT` (local and Preview only; ignored when `VERCEL_ENV=production`) simulates one
failure without contacting the provider or database it replaces:

| Value | Effect |
| --- | --- |
| `mailgun_reject` | Mailgun "rejects", so Resend is tried |
| `mailgun_timeout` | Mailgun result "unknown", so nothing else is sent |
| `resend_fail` | Resend "rejects" |
| `db_fail` | the save fails |
| `mark_fail` | recording the result fails |

Run on staging (synthetic data only: first name `E2E`, email `e2e+<reference>@example.com`,
message containing `OLEA-E2E-<timestamp>`; never the booking address). First apply the Mailgun migration
to staging and set `MAILGUN_PRIMARY_ENABLED=true`, `MAILGUN_API_KEY`, `MAILGUN_DOMAIN` and
`MAILGUN_API_BASE` in Vercel Preview. Real Mailgun and Resend keys are needed.

> **Open question before the email checks:** the recipient is fixed in code (`booking@oleasocial.co.uk`),
> and nothing redirects Preview email to a developer inbox. A real send from Preview therefore reaches the
> booking inbox. Agree how to run the email checks (e.g. a Preview-only recipient setting, or the client's
> OK for each labelled test) before sending anything. The `mailgun_timeout`, `resend_fail` and `db_fail`
> checks send no email at all.

- [ ] Happy path via Mailgun → `sent` with provider `mailgun`, and exactly one email arrives
- [ ] `mailgun_reject` → Resend → `sent` with provider `resend`
- [ ] `mailgun_timeout` → `unconfirmed` with provider `mailgun`, and no second email
- [ ] both providers fail (`resend_fail` with `MAILGUN_PRIMARY_ENABLED=false`) → thank-you page, row `failed`
- [ ] `db_fail` → error message with the phone number, no row, no email
- [ ] double submit / same `submissionId` twice → one row, one email
- [ ] honeypot filled and 6th request from one IP (429) → no row
- [ ] anonymous Data API access (publishable key) can neither read nor insert
- [ ] `mark_fail` → row stays `pending` and appears under "Needs attention" after 5 minutes

Clean up test rows in the SQL Editor (the server key cannot delete):

```sql
delete from public.private_dining_enquiries where first_name = 'E2E' and message like '%OLEA-E2E-%';
```

## Data protection (UK GDPR)

The table holds personal data: names, email addresses, phone numbers and free-text messages.
- **Privacy notice:** the site has no privacy page yet. Before go-live, the restaurant's privacy
  notice must say that enquiries are stored (by Supabase, as processor) as well as emailed, why,
  and for how long.
- **Retention:** decide a period with the client, e.g. delete enquiries that did not become
  bookings after 12 months:
  `delete from public.private_dining_enquiries where created_at < now() - interval '12 months' and team_status <> 'booked';`
  (SQL Editor; schedule it monthly, or add a cron later).
- **Erasure requests:** delete the person's rows in the SQL Editor (`where email = '…'`).
- Production lives in the London region; staging must only ever hold synthetic data.

## Supabase plan, keepalive and backups

Production (`olea-production`) runs on the **Free** plan, decided on 10 Dec 2026. Free has two
limits that matter here.

**Pausing.** Supabase pauses Free projects after 1 week of inactivity. While a project is paused,
every enquiry fails to save: customers get the 503 message and the phone number, and no email is
sent. A daily keepalive prevents this:

- `vercel.json` schedules a Vercel Cron job at 06:00 UTC. On the Hobby plan it can run any time
  within that hour.
- Vercel calls `GET /api/cron/keepalive` with `Authorization: Bearer <CRON_SECRET>`. Anything else
  gets 401, compared in constant time.
- The route reads one row id (`select id limit 1`) with the secret key and writes nothing.
- It answers `{ "ok": true }`, or 503 `{ "ok": false }` if the database didn't answer within 8s.
  That's longer than the enquiry route's deadlines, because nobody waits on the keepalive and the
  first query after a quiet day can be slow.
- It logs one `enquiry_keepalive` line and never returns data.
- Cron jobs run only on production deployments.
- Each deployment captures `CRON_SECRET` when it's built, so a changed secret takes effect after the
  next deploy.
- **Check it:** in Vercel → Settings → Cron Jobs → View Logs (or the runtime logs), there should be
  one `enquiry_keepalive` line with `"outcome":"ok"` a day. If the line says `"unauthorized"` with
  `"reason":"not_configured"`, `CRON_SECRET` is missing in Production.
- Supabase doesn't define what counts as activity. A daily API read is the usual approach, but check
  the project's status in the dashboard after the first week.
- `olea-staging` gets no keepalive, because crons don't run on Preview. Restore it from the Supabase
  dashboard when it pauses; that's acceptable for staging only.

**No automatic backups.** Supabase takes daily backups only on Pro and above (7 days on Pro). If the
production project or its data is lost, every stored enquiry is gone. Recommended:

- **A weekly CSV export.** In Supabase, open Table Editor → `private_dining_enquiries` → Export →
  CSV, or run a `select` in the SQL Editor and download the result.
  - The export is personal data. Keep it in one access-controlled place (not email or a personal
    laptop), and delete old exports in line with the retention period above.
  - Supabase also suggests `supabase db dump` for off-site backups.
- **Upgrade to Pro when the client agrees.** That ends the pausing and adds 7 days of daily
  backups. The keepalive is then unnecessary, but harmless.

## Rollback

1. Revert the pull request. The previous code emails without storing.
2. Optionally remove the schema, **which deletes every stored enquiry** (export first). The SQL is at
   the top of the migration file:
   `drop function if exists public.claim_private_dining_enquiry_send(uuid); drop table if exists public.private_dining_enquiries; drop function if exists public.private_dining_enquiries_set_updated_at();`
3. The Supabase environment variables can stay; the reverted code ignores them.
