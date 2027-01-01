# Group booking email: Mailgun primary, Resend fallback

The browser posts the private dining form to `/api/private-dining-enquiry`. Validation, the honeypot
and the five-per-ten-minute per-IP limit run first. Every valid enquiry is then **saved to Supabase
before any email is attempted** (see [enquiry-storage.md](enquiry-storage.md)), and one request
claims the right to send its notification email to `booking@oleasocial.co.uk`:

- **Mailgun is the primary provider** (decided 10 Dec 2026). It sends from
  `bookings@notify.oleasocial.co.uk` through Mailgun's **EU** region.
- **Resend is the fallback.** It is used only when Mailgun did not take the email: Mailgun is off or not
  configured, or it explicitly rejected the email. It sends from `bookings@mail.oleasocial.co.uk`.
- Until `MAILGUN_PRIMARY_ENABLED=true` is set, every email goes through Resend, which is today's live
  behaviour.

Both providers get the same subject, the full enquiry as plain text, and the customer's address as
Reply-To. Fields the browser sends beyond the form's own never reach a provider. The result is recorded
on the stored row (`notification_status`, `notification_provider`). Once the enquiry is saved, the
customer always sees the thank-you page, whatever the email result.

## Routing

| Mailgun result | Action | Outcome / provider | `notification_status` |
| --- | --- | --- | --- |
| HTTP 2xx **and** JSON with a non-empty string `id` | Accepted; Resend is **not** called | `accepted` / `mailgun` | `sent` |
| Off or not fully configured (see [Configuration](#configuration)) | No Mailgun request; use Resend | Resend's result | Resend's |
| HTTP 4xx except 408 and 409 (e.g. 400, 401, 403, 404, 420, 429) | Explicit rejection; use Resend | Resend's result | Resend's |
| Timeout, network error, 408, 409, 5xx, redirect, non-JSON, or 2xx without `id` | Unknown; **no** automatic second send | `unknown` / `mailgun` | `unconfirmed` |

Resend is unchanged: accepted means HTTP 2xx with a non-empty `id`. A Resend 4xx (except 408/409) is
`rejected` (row `failed`), anything uncertain is `unknown` (row `unconfirmed`), and a missing
`RESEND_API_KEY` is `unavailable` (row `failed`).

Each provider has its own **8-second deadline** covering the response headers and the body. The worst case
for email is 16 seconds (Mailgun rejects just under 8 s, then Resend times out), inside the route's
`maxDuration = 30`; the full budget including the database is in
[enquiry-storage.md](enquiry-storage.md#time-budget).

### Duplicate-send trade-off

A provider can accept an email and still time out, drop the connection or answer 5xx. **Mailgun has no
idempotency key** for sending, so re-sending an uncertain Mailgun result through Resend could deliver the
enquiry twice. We therefore never do: an uncertain result is recorded as `unconfirmed` for the team to
check in the booking inbox, and it is never re-sent automatically. That gives up the fallback in those
cases to avoid duplicates. There are no automatic retries.

Duplicates from the customer's side (double clicks, retries after a lost connection) are prevented
before any provider is called: the form sends one `submissionId` per enquiry, `submission_id` is unique,
and exactly one request can claim a stored row's email (see
[enquiry-storage.md](enquiry-storage.md#retries-and-duplicates)). This is still not an exactly-once
delivery system, and provider acceptance is not confirmed inbox delivery.

## The Mailgun request

- `POST ${MAILGUN_API_BASE}/v3/${MAILGUN_DOMAIN}/messages`, e.g.
  `https://api.eu.mailgun.net/v3/notify.oleasocial.co.uk/messages`.
- `Authorization: Basic base64("api:" + MAILGUN_API_KEY)`. The key is a **Domain Sending Key**, which
  can only send for its own domain.
- The body is a `multipart/form-data` form built with Node's built-in `FormData`, the encoding Mailgun
  documents for this endpoint. `fetch` sets the `Content-Type` and boundary. There is no Mailgun SDK
  and no new dependency.

| Field | Value |
| --- | --- |
| `from` | `Olea Social <bookings@${MAILGUN_DOMAIN}>` |
| `to` | `booking@oleasocial.co.uk` (fixed in code) |
| `subject` | `Private dining enquiry from <name>`, with any line break replaced by a space |
| `text` | the full enquiry |
| `h:Reply-To` | the customer's email address |
| `o:tracking`, `o:tracking-clicks`, `o:tracking-opens` | `no`: no tracking pixel, no rewritten links, no open or click data |

There is no `o:tag` and no `v:` variable, so no customer data is copied into Mailgun's tags, events or
webhooks. Requests use `redirect: "error"` and `cache: "no-store"`.

## Configuration

All server-side only; none may have a `NEXT_PUBLIC_` prefix.

| Variable | Purpose |
| --- | --- |
| `MAILGUN_PRIMARY_ENABLED` | Exactly `true` turns Mailgun on as primary. Absent or any other value: off, Resend only. |
| `MAILGUN_API_KEY` | Domain Sending Key for `MAILGUN_DOMAIN`. Never an account-wide (primary) key. |
| `MAILGUN_DOMAIN` | Sending subdomain: `notify.oleasocial.co.uk`. Must be a plain host name. |
| `MAILGUN_API_BASE` | `https://api.eu.mailgun.net`. Exactly that or `https://api.mailgun.net` (US), no trailing slash. |
| `RESEND_API_KEY` | Unchanged; the fallback. |

Mailgun is **ready** only when the flag is exactly `true` and the key, domain and a valid base are all
present. Otherwise the app logs `mailgun` / `unavailable`, makes no Mailgun request and goes straight to
Resend. There are no defaults in code: an unset base means Mailgun is unavailable.

**Before setting `MAILGUN_PRIMARY_ENABLED=true` anywhere**, apply
`supabase/migrations/20261210143227_notification_provider_mailgun.sql` to that environment's Supabase
project. Without it the database refuses `notification_provider = 'mailgun'`, recording the result fails
and the row stays `pending`.

**Rollback** at any time: set `MAILGUN_PRIMARY_ENABLED=false` and redeploy. That returns to Resend only.

## EU data region

The sending domain is created in Mailgun's EU region, and the app only ever calls the EU API host
(`https://api.eu.mailgun.net`). Each email contains the customer's name, email, phone number and message,
so Mailgun is a processor of that personal data, as Resend already is. Tracking is off, so Mailgun holds
no open or click data about the team. The restaurant's privacy notice should name the email providers
along with Supabase (see [enquiry-storage.md](enquiry-storage.md#data-protection-uk-gdpr)).

## Going live

These steps are for a person to do, in order. None is done by the code or by CI.

1. **Mailgun:** add a card (the plan stays free) so a custom domain can be used, switch the region selector
   to **EU**, and add the domain `notify.oleasocial.co.uk` in the EU region.
2. **DNS (GoDaddy):** add **only** the records Mailgun shows for `notify.oleasocial.co.uk`: the SPF TXT and
   DKIM TXT records. Skip the tracking CNAME (tracking is off). **Do not touch** the root MX, root SPF,
   Microsoft 365, autodiscover, `mail.` or `send.mail` (Resend) records.
3. Wait until Mailgun shows the domain as verified.
4. Create a **Domain Sending Key** for that domain. Delete any other Mailgun API key that has been shown on
   screen or shared.
5. Apply the new migration to **staging**, then **production** (SQL Editor or Supabase CLI, as in
   [enquiry-storage.md](enquiry-storage.md#database-and-migrations)).
6. **Vercel Preview:** set `MAILGUN_API_KEY`, `MAILGUN_DOMAIN`, `MAILGUN_API_BASE` and
   `MAILGUN_PRIMARY_ENABLED=true`. Run the [staging checklist](enquiry-storage.md#fault-injection-and-the-staging-checklist)
   with synthetic data only, sending to a developer inbox, never `booking@`.
7. With the client's approval, send one labelled test to `booking@` and confirm it lands in the inbox, not
   junk.
8. Merge the pull request. Then set the same variables in Vercel **Production**, with
   `MAILGUN_PRIMARY_ENABLED=true` last.
9. Rollback: `MAILGUN_PRIMARY_ENABLED=false`, then redeploy.

## Diagnostics and verification

Each attempt logs one `enquiry_email` line with only `provider`, `outcome`, HTTP `status` (when there is
one), `correlationId` (shared with the stored row's `correlation_id`) and `fault` (fault injection only).
Logs never contain API keys, customer names or contact details, messages, provider response bodies or
exception text.

Run `npm test`, `npm run lint`, `npx tsc --noEmit` and
`WORDPRESS_URL=https://cms.oleasocial.co.uk npm run build` (the override builds without a local
WordPress). The tests mock every network request; nothing reaches Mailgun or Resend. They cover the
routing table above, every configuration gate, the exact Mailgun request (URL, Basic auth, form fields,
tracking off), Resend still sending JSON, timeouts during headers and body, fault injection, log
privacy, storage, duplicates, validation, the honeypot, rate limiting and the form. Inbox delivery is
checked by hand (steps 6 and 7 above).

Official references:
- [Send a message (API reference)](https://documentation.mailgun.com/docs/mailgun/api-reference/send/mailgun/messages/post-v3--domain-name--messages)
- [Sending messages via HTTP](https://documentation.mailgun.com/docs/mailgun/user-manual/sending-messages/send-http)
- [API overview: base URLs, status codes, rate limits](https://documentation.mailgun.com/docs/mailgun/api-reference/api-overview)
- [Authentication and Domain Sending Keys](https://documentation.mailgun.com/docs/mailgun/api-reference/mg-auth)
- [API key management](https://documentation.mailgun.com/docs/mailgun/user-manual/api-key-mgmt/rbac-mgmt)

## FormSubmit removed on 10 December 2026

FormSubmit was the planned primary provider but was never enabled in production. Its server-to-server
POSTs never returned response headers in any test, locally or from a hosted Vercel preview: each one
connected and completed TLS, then timed out waiting for the response, so acceptance, activation and inbox
delivery were never confirmed. It also needed its CAPTCHA switched off for server requests. It was
replaced by Mailgun, and its code, the three `FORMSUBMIT_*` flags and the `formsubmit_*` fault values
were removed. The database still allows `notification_provider = 'formsubmit'` for any historic row. The
full diagnostics log is in this file's git history (before this change).
