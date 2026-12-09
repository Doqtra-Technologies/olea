# Proposal: staff dashboard for private dining enquiries (`/admin/enquiries`)

Status: **proposal only**, for a later pull request. Nothing here is built yet. Until it is, staff
find failed emails with the SQL query in [enquiry-storage.md](enquiry-storage.md).

## Goal

Give the events team one place to see every stored enquiry, newest first, with a **Needs
attention** list shown by default. That list holds enquiries whose email `failed`, is
`unconfirmed`, or has been `pending` for over 5 minutes, with a count badge. Each enquiry gets a
detail view with a reply-by-email link and a team status (`new`, `contacted`, `booked`, `declined`,
`spam`). There are no alerts of any kind (by design).

## Sign-in: Supabase Auth magic links with `@supabase/ssr`

- Add `@supabase/ssr` (the only new dependency) for cookie-based sessions. A browser client is
  needed only for the sign-in form, using `NEXT_PUBLIC_SUPABASE_URL` and
  `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. Those two are public by design; the enquiry route keeps
  using only the server secret key.
- `/admin/sign-in`: an email field. A Server Action checks the address against `ADMIN_EMAILS`
  (comma-separated, server-only env var) and only then calls `signInWithOtp` with
  `shouldCreateUser: false`. Staff accounts are created once from the Supabase dashboard
  (Authentication → Users → Invite). The page always shows the same "If this address is allowed,
  a link is on its way" message, so it doesn't reveal who is on the list.
- `/auth/confirm`: a Route Handler that exchanges the link's `token_hash` for a session
  (`verifyOtp`) and redirects to `/admin/enquiries`. The magic-link email template must link to
  `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email&next=/admin/enquiries`
  (the server-side PKCE flow), not the default `{{ .ConfirmationURL }}`.
- Check the installed `@supabase/ssr` version's README at implementation time. Use its
  `getAll`/`setAll` cookie adapter, and verify sessions on the server with `auth.getClaims()` or
  `auth.getUser()`, never `getSession()` alone.

### Email delivery for magic links: Resend SMTP (required)

Supabase's built-in email only delivers to members of the Supabase project's team, is limited to
2 messages per hour on every plan, and is best-effort. That's unusable for staff sign-in. Set up
custom SMTP in **each** Supabase project (Authentication → Emails → SMTP settings):

| Setting | Value |
| --- | --- |
| Host / port | `smtp.resend.com`, 465 (TLS) or 587 (STARTTLS) |
| Username | `resend` |
| Password | a **new** Resend API key with sending access only, separate from the app's `RESEND_API_KEY` so either can be revoked alone |
| Sender | e.g. `Olea Social <no-reply@mail.oleasocial.co.uk>` (domain already verified in Resend) |
| Rate limit | Supabase sets 30/hour when custom SMTP is enabled in the dashboard; enough for staff |

Resend is listed by Supabase as a supported SMTP provider (resend.com/docs/send-with-supabase-smtp).
Test on `olea-staging` with a developer inbox first. Production SMTP uses the same Resend domain.

### Redirect URLs (Authentication → URL Configuration)

| Project | Site URL | Additional redirect URLs |
| --- | --- | --- |
| production | `https://www.oleasocial.co.uk` | `https://www.oleasocial.co.uk/auth/confirm` |
| olea-staging | the staging Preview URL | `https://<staging preview domain>/auth/confirm`, `http://localhost:3000/auth/confirm` |

Never add localhost or preview URLs to the production project.

## Next.js 16 specifics

- **`proxy.ts`, not `middleware.ts`** (renamed in Next 16; Node.js runtime by default). Limit its
  matcher to `/admin/:path*` and `/auth/:path*` so the public site is untouched. It only refreshes
  the Supabase session cookie and redirects obviously signed-out visitors (an optimistic check).
  It is not the authorization layer.
- **Async request APIs:** `await cookies()` in the server Supabase client helper.
- **Cache Components (`cacheComponents: true`):** reading cookies is runtime data, so with Cache
  Components a cookie read outside `<Suspense>` is a build error. Each admin page renders a static
  shell (heading, tabs) and puts the session check and the enquiry list inside `<Suspense>`. Set
  `export const instant = false` on the admin layout if navigation validation complains while
  migrating. Never `use cache` anything holding enquiry data. Personal data must not go into
  cache keys or tags.
- **Authorization close to the data:** a Data Access Layer (`lib/admin-auth.ts`, `server-only`)
  with `requireAdmin()`: verify the session on the server, then check the email against
  `ADMIN_EMAILS`. Every admin page and **every Server Action** calls it first. Server Actions are
  reachable by direct POST, so a check on the page alone isn't enough.
- **No indexing, no caching of personal data:** `metadata.robots = { index: false, follow: false }`
  on the admin layout, plus `X-Robots-Tag: noindex` and `Cache-Control: private, no-store` on
  `/admin` and `/auth` responses (set in the proxy).

## Data access and a new migration

Recommended: the dashboard queries **as the signed-in user** (role `authenticated`), so the
database enforces access as well as the app.

New migration (the Phase 1 migration stays unchanged and `anon` stays without privileges):

```sql
create schema if not exists private;          -- not exposed through the Data API
create table private.enquiry_admins (email text primary key);
create function private.is_enquiry_admin() returns boolean
  language sql stable security definer set search_path = ''
  as $$ select exists (select 1 from private.enquiry_admins where email = lower(auth.jwt() ->> 'email')) $$;
revoke all on function private.is_enquiry_admin() from public, anon;
grant usage on schema private to authenticated;
grant execute on function private.is_enquiry_admin() to authenticated;

grant select on table public.private_dining_enquiries to authenticated;
grant update (team_status) on table public.private_dining_enquiries to authenticated;  -- column-level only
create policy "enquiry admins read" on public.private_dining_enquiries
  for select to authenticated using (private.is_enquiry_admin());
create policy "enquiry admins set team status" on public.private_dining_enquiries
  for update to authenticated using (private.is_enquiry_admin()) with check (private.is_enquiry_admin());
```

Signed-in users who aren't admins then see zero rows, and even an admin can only change
`team_status`. The cost is that the allowlist lives in two places: `ADMIN_EMAILS` gates the app,
and `private.enquiry_admins` gates the database. Document both, or later drop the env var and
have the app call `private.is_enquiry_admin()` instead. The simpler alternative is to query with
the secret key after `requireAdmin()`. That needs no migration, but a bug in the app check would
expose everything, so it isn't recommended.

## Pages

- `/admin/enquiries`: the **Needs attention** tab is the default, with a count badge
  (`failed` / `unconfirmed` / `pending` over 5 minutes, newest first, optionally only
  `team_status = 'new'`). An **All** tab lists everything newest first, 50 per page. The table
  shows date, name, party size, event date, email status and team status. It is responsive down
  to 375px.
- `/admin/enquiries/[id]`: all fields, a `mailto:` reply link (customer's address, subject "Your
  private dining enquiry at Olea Social"), the notification details, and a team status select
  that saves through a Server Action (`requireAdmin()`, input validated against the five values,
  then `revalidatePath`).
- Sign out: a Server Action calling `auth.signOut()`.

## Tests

- Unauthenticated: the page redirects to `/admin/sign-in`, and the status Server Action is refused
  with nothing changed.
- Signed in but not allowlisted: page refused, action refused.
- Allowlisted: list, detail and status change work; only `team_status` changes.
- The sign-in action sends no link to a non-allowlisted address, and its response doesn't change.
- RLS, tested against a throwaway Postgres as for the Phase 1 migration: `authenticated` non-admin
  sees 0 rows and cannot update; an admin can update `team_status` only; `anon` still has nothing.
- No PII in logs; admin responses carry `no-store` and `noindex`.

## Manual setup before that PR can ship

1. Resend: create the SMTP API key; set custom SMTP in both Supabase projects.
2. Supabase: URL configuration (table above); magic-link template using `token_hash`; invite staff users.
3. Vercel: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and `ADMIN_EMAILS`
   for Production (production project) and Preview (staging project).
4. Insert staff emails into `private.enquiry_admins` in each project.

## Open questions

- Who is on the allowlist, and who maintains it?
- Should "Needs attention" hide enquiries the team has already handled (`team_status <> 'new'`)?
- Retention: should the dashboard offer delete (needs a DELETE policy and grant), or stay SQL-only?
