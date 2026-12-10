# Group booking email: FormSubmit primary, Resend fallback

**Review status:** The implementation is ready for code review, but FormSubmit
must remain disabled. Hosted POST requests complete TLS and then time out while
waiting for response headers. Actual Olea-form activation and client-inbox
delivery are not verified. Resend continues operating until setup is complete.

The browser posts to `/api/private-dining-enquiry`. Validation, honeypot and the
existing five-per-ten-minute per-IP limit run before providers. Once activated and
enabled, FormSubmit is tried first. Resend is secondary, sending from
`bookings@mail.oleasocial.co.uk` to `booking@oleasocial.co.uk`. FormSubmit uses the
same fixed recipient. Until FormSubmit is enabled, Resend continues handling enquiries.
Both providers receive every validated enquiry field and customer Reply-To.
Arbitrary client control fields never reach providers.

**Storage first:** every valid enquiry is now saved to Supabase *before* any email is
attempted, and the result below is recorded on the stored row (`notification_status`).
Once the enquiry is saved the customer always sees the thank-you page, whatever the email
result. See [enquiry-storage.md](enquiry-storage.md) for the flow, duplicates and the
"Needs attention" query.

## Routing and duplicate-send tradeoff

| FormSubmit outcome | Action |
| --- | --- |
| HTTP success and JSON `success` exactly `true` or `"true"` | Accepted; do not call Resend |
| Disabled, activation unconfirmed or CAPTCHA opt-in missing | Use Resend |
| Explicit JSON rejection, activation-required response, or HTTP 4xx except 408/409 | Use Resend |
| Timeout, network error, 408/409, 5xx, redirect or malformed response | Unconfirmed; no automatic second send |

Resend acceptance requires HTTP success and a nonempty message ID. Each provider
has an eight-second deadline, covering headers and body reads. The route declares a
30-second maximum duration, honored by supported deployment platforms.

A provider may accept an email before timing out or returning 5xx. We avoid an
automatic second send on uncertain outcomes, sacrificing fallback availability in
those cases to reduce duplicates. There are no automatic retries. An uncertain send
is recorded as `unconfirmed` on the stored enquiry for the team to check; it is never
re-sent, and the customer is not asked to resubmit. Enquiries are stored durably and
deduplicated by the form's `submissionId`, and one request claims each send, but
provider behavior can still duplicate mail: this is not an exactly-once delivery system.
Activation-related
submissions may be retained by FormSubmit, creating another potential duplicate
if the form is activated later after Resend already accepted a fallback.

Provider acceptance is not confirmed inbox delivery. The thank-you redirect and
one-time conversion event follow a successful save, whatever the email result. A
failed save (`503 ENQUIRY_NOT_SAVED`) or a lost connection retains the customer's form
values and shows the restaurant telephone link; a retry with unchanged values reuses
the same submission ID, so it cannot store or send the enquiry twice, while an edited
retry is a new enquiry with a new ID. Existing honeypot submissions retain
their deliberate fake-success behavior without storing or sending.

## Configuration and activation

All flags default to false; none should use a `NEXT_PUBLIC_` prefix.

| Variable | Purpose |
| --- | --- |
| `RESEND_API_KEY` | Existing Resend key; used when FormSubmit is unavailable or explicitly rejects |
| `FORMSUBMIT_PRIMARY_ENABLED` | Set `true` only after setup to prefer FormSubmit |
| `FORMSUBMIT_ACTIVATION_CONFIRMED` | Operator attestation that this recipient/form is activated and tested |
| `FORMSUBMIT_ALLOW_NO_CAPTCHA` | Explicit acceptance of the server-side CAPTCHA limitation below |

1. Keep `FORMSUBMIT_PRIMARY_ENABLED=false` during setup. Existing Resend remains active.
2. In a controlled setup, send a clearly labelled synthetic activation request to
   `https://formsubmit.co/ajax/booking@oleasocial.co.uk`, with the fixed production
   `_url` of `https://www.oleasocial.co.uk/private-dining`. Use the payload in
   `lib/enquiry-email.ts` and no real customer details. This intentional live action
   sends an activation email; the booking mailbox owner must open its activation link.
3. Send a second controlled server-side request using the same URL and recipient.
   Confirm both the JSON acceptance response and actual receipt in the booking
   mailbox (including spam). HTTP 200 alone is insufficient. These live steps have
   not been performed as part of implementation.
4. After successful activation and receipt, set all three FormSubmit flags to
   `true` in the intended deployment environment. Apply through the usual deployment
   process. Activation is an operator attestation, not a programmatic status check:
   the public docs provide no activation-check endpoint for this integration.
5. In an isolated preview with synthetic data, verify FormSubmit acceptance skips
   Resend, then exercise Resend fallback using mocked or controlled explicit
   FormSubmit rejection. Never deactivate the production form or break its DNS to
   test a failure. Keep the valid Resend key configured and verify its inbox delivery.
6. To revert to Resend-only operation, set `FORMSUBMIT_PRIMARY_ENABLED=false` and
   apply configuration through the normal deployment process.

## Provider limitations and CAPTCHA

The official AJAX guide documents JSON requests, but no formal versioned acceptance
schema or server-to-server SLA. We accept only explicit boolean/string `true`, reject
activation messages, and fail closed on other shapes. Controlled compatibility
verification is required before enabling; response-contract changes may need a
parser update. A positive response does not prove inbox delivery or bypass filtering.

The fixed `_url` follows FormSubmit's FAQ guidance for requests without a browser
referrer. Interactive CAPTCHA cannot be completed by a server-to-server request.
The implementation uses the documented `_captcha=false` option only after the
operator opts in. Existing validation, honeypot and in-memory per-instance rate
limiting remain in place, but are weaker than a CAPTCHA or distributed rate limit.
FormSubmit recommends CAPTCHA and warns of restrictions without it. Its autoresponse
feature does not work for AJAX submissions; no autoresponse is requested.

FormSubmit may retain unactivated submissions for 30 days. Enabling this provider
sends customer details to an additional service; review its privacy and service
terms before operational enablement. There is no inbox receipt check or delivery
webhook in this implementation.

Official references:
- [AJAX requests](https://formsubmit.co/ajax-documentation)
- [Reply-To, control fields and CAPTCHA](https://formsubmit.co/documentation)
- [Activation, retention and `_url`](https://formsubmit.co/help)

## Diagnostics and verification

Structured logs include provider, outcome, HTTP status when available and a
server-generated correlation ID shared across attempts. They exclude API keys,
customer contact details, payloads, provider response bodies and raw exceptions.

Run `npm test`, `npm run lint`, `npx tsc --noEmit` and `npm run build`.
Tests mock all network requests and use Node's runner with the existing TypeScript
compiler, without new dependencies. Coverage includes provider order, rejection,
missing configuration, activation gates, allowlisted payloads, malformed responses,
timeouts during headers/body, validation, honeypot, local rate limiting, log privacy,
form preservation, redirects and one-time conversion behavior. UI tests execute
handlers/effects with mocked React hooks; deployed browser and inbox checks remain
manual. The runner uses Node 26 APIs, matching the current development environment.

## Setup review: 10 December 2026

- Existing implementation retained; no provider-order or recipient changes required.
- `npm test`: 34 mocked checks passed; lint and TypeScript checks passed.
- Sandbox build reproduced the CSS-worker port restriction. After preserving the
  generated Turbopack cache and building outside the sandbox, compilation succeeded.
  Default page generation then failed because the local WordPress service at port
  8081 was unavailable. A command-only override to the documented production CMS
  (`WORDPRESS_URL=https://cms.oleasocial.co.uk npm run build`) completed successfully.
  No environment files or build-system configuration were changed.
- Read-only Vercel inspection found the existing production `RESEND_API_KEY` and
  no FormSubmit flags. Secret values were not read or displayed.
- With user approval, one synthetic activation request was attempted for the
  developer's address, nikhilbajantri86@gmail.com, using the production form URL.
  Reference: `OLEA-ACT-20261210`. The request timed out after ten seconds with no
  response. Acceptance, activation and receipt remain unconfirmed. No automatic
  retry was made. The application recipient remains `booking@oleasocial.co.uk`.
- Developer-address activation does not verify the client recipient. Client
  activation and an actual booking-inbox receipt check remain required.

### Production change plan (not executed)

1. Resolve the uncertain developer test by checking the mailbox and spam folder;
   have the owner follow an activation link if present. Obtain approval for the
   separate controlled receipt test before sending it.
2. Prepare and obtain approval for client-recipient activation, then confirm the
   mailbox owner's activation and a separate controlled inbox receipt check.
3. Review a clean committed change set and validate a preview before production.
   A push/merge to `main` auto-deploys: do not push there before production approval.
4. After activation, receipt evidence, checks and deployment approval, set only
   `FORMSUBMIT_PRIMARY_ENABLED=true`, `FORMSUBMIT_ACTIVATION_CONFIRMED=true` and
   `FORMSUBMIT_ALLOW_NO_CAPTCHA=true` for Production in the linked `olea-social`
   project. Preserve `RESEND_API_KEY`, `WORDPRESS_URL` and `REVALIDATE_SECRET`.
5. Deploy the reviewed revision using the normal project process. Obtain separate
   permission for one clearly labelled production form test. Verify the thank-you
   redirect, provider acceptance and actual booking-inbox receipt.
6. Rollback: set `FORMSUBMIT_PRIMARY_ENABLED=false`, then redeploy the reviewed
   implementation with that configuration to restore Resend-only routing. Retain
   the valid Resend key and confirm the resulting deployment is serving production.

### Developer activation retry

The user approved one retry to `nikhilbajantri86@gmail.com`. The reviewed synthetic
payload (717 bytes) was uploaded, but the request received no response before the
45-second deadline (curl exit 28, HTTP status unavailable). Upload completion is
not evidence of provider acceptance, activation, or inbox delivery. No further
automatic sends were made and no production flags were enabled. Browser-based
activation is the next diagnostic step; server-side acceptance and mailbox receipt
must still be tested before production enablement.

### Actual Olea URL server-side diagnostic

The user supplied screenshots confirming activation of `https://formsubmit.co/live-demo`
and inbox receipt of an earlier demo submission to the developer address. That is
browser-demo evidence only, not activation or delivery evidence for the Olea URL.

On 10 December 2026 the existing implementation was reviewed again against the
official AJAX, controls and FAQ documentation. A temporary harness at
`/tmp/olea-formsubmit-server-check.mjs` transpiles the existing email helper in
memory and overrides only the outgoing FormSubmit recipient to
`nikhilbajantri86@gmail.com`. It uses the actual application payload, the actual
Olea `_url` and eight-second timeout; it blocks any Resend network request and
changes no application files, environment files, production flags or secrets.
Its default mode prepares a request without sending it.

A read-only HEAD to the AJAX endpoint received HTTP 405 in approximately 0.63s,
confirming DNS, TLS and endpoint connectivity. This does not establish POST support
from this environment or explain the stalled POST responses.

After the user reviewed the exact synthetic contents and approved one request,
reference `OLEA-SERVER-20261210-01` was sent using the temporary harness. It aborted
after approximately 8.01 seconds with no provider response. The application logged
`unknown`; only one provider attempt occurred. Acceptance, activation and inbox
receipt for the Olea URL remain unconfirmed. No automatic retry or secondary email
was sent. Prior longer curl attempts also timed out, so increasing the application
timeout is not an established fix. The cause could be service-side processing,
restrictions or the request path/network; no specific cause has been proven.

The next diagnostic is the same reviewed request from a separate controlled hosted
or user-terminal environment, with separate permission for another live send. This
can distinguish environment-specific behavior from broader service compatibility.
Do not activate production flags, replace the client recipient, or request client
activation as proof of reliability while the server-side path is still unverified.

Checks rerun: all 34 mocked tests, lint and TypeScript passed. The production build
also passed outside the sandbox using the documented command-only production CMS
URL override. No build-system changes or deployment were performed.

### Follow-up executed with user authorization

At the user's request to execute the next test directly, a second isolated harness
used `nikhilbajantri86@gmail.com` for both recipient and Reply-To, reference
`OLEA-SERVER-20261210-02`. The one live request again aborted after about 8.01s
without provider response. No secondary email, automatic retry, client-address
request or production configuration change occurred.

Subsequent read-only diagnostics sent no forms: native Node fetch HEAD timed out
at five seconds, both normally and with Node's environment-proxy option. No proxy
variables were configured. Separate curl HEAD requests with HTTP/1.1 and HTTP/2
also timed out at eight seconds. Earlier HEAD probes returned HTTP 405 promptly,
so endpoint connectivity is intermittent or dependent on the request path/environment;
the results do not establish a specific protocol, payload or activation defect.
The server-side integration remains unverified and FormSubmit must remain disabled
until a controlled hosted test or provider investigation resolves this blocker.

### Isolated Vercel preview verification

An isolated diagnostic Next.js preview was prepared under
`/tmp/olea-formsubmit-preview-wWM00d` and deployed with user authorization to:
https://olea-social-ngezaqciy-nikhilbajantri86-gmailcoms-projects.vercel.app
Deployment: `dpl_972sGx5F8diSs1yk56jnV5J7vWMt` (Preview, READY, Node 26.x, lhr1).
Only ten reviewed diagnostic files were uploaded; no repository environment files,
CMS data, production application pages, or credentials were included in source.
The copied request/deadline/parser implementation matches the existing helper;
production routing was omitted, leaving only the fixed developer FormSubmit URL.
There is no Resend sending path and no client-recipient path in this preview.

The preview has a deployment-specific private token, a 24-hour endpoint expiry,
Vercel Authentication, a required fixed test reference and best-effort per-instance
attempt prevention. The token is not in the page or repository. The operator-side
invocation script also refuses a repeated send. These controls do not claim global
exactly-once delivery. Opening the page or GET endpoint sends no email.

Verification before the live test:
- Nine mocked preview safety checks passed, including production/expiry guards,
  missing/invalid token denial, fixed-recipient payload and uncertain-outcome behavior.
- Preview TypeScript check passed; Vercel build completed successfully.
- Authenticated GET returned HTTP 200 with the exact reviewed test payload.
- POST without the private token returned HTTP 403 without sending.
- Unauthenticated public access redirected to Vercel SSO.

After separate explicit approval, exactly one controlled POST was invoked:
reference `OLEA-VERCEL-20261210-01`, recipient and Reply-To
`nikhilbajantri86@gmail.com`, actual `_url`
`https://www.oleasocial.co.uk/private-dining`, synthetic booking fields only.
The API returned HTTP 502 with provider outcome `unknown`. Runtime logs in lhr1
showed no provider HTTP status and the unknown result approximately eight seconds
after invocation, consistent with the existing provider deadline. Acceptance,
activation and inbox receipt remain unconfirmed. No automatic retry occurred.
The server-side failure therefore also occurs in the hosted preview, and is not
established to be a local-terminal-only issue. No specific underlying service or
network cause has been proven.

A subsequent read-only check of the production booking page returned HTTP 200,
contained the existing enquiry form, and did not contain the diagnostic page.
Production flags, recipient and Resend configuration remain unchanged. Leave
FormSubmit disabled pending resolved server-side compatibility and verified
client-mailbox activation/delivery. Do not promote this diagnostic deployment.

### Connection-stage investigation (10 December 2026)

The existing isolated preview was extended with a protected, read-only
`/api/transport-check` diagnostic. No messages were sent by that diagnostic.
It confirmed successful DNS (27 ms), verified TLS (45 ms, negotiated h2),
HEAD to the documentation page (200), and HEAD to the test AJAX endpoint (405).
Native `node:https` returned HEAD headers in 168 ms; native fetch and HTTP/2 HEAD
completed in approximately 5.7 seconds. These differences justified a separately
approved instrumented standard-HTTPS POST, not a production transport change.

That test ran on preview deployment `dpl_pomALFRgbKCaxTVMNmCxvaQBHYK5`:
https://olea-social-kyyrhszf4-nikhilbajantri86-gmailcoms-projects.vercel.app
The instrumented endpoint is protected by Vercel Authentication, a private token,
an expiry, a fixed Gmail recipient, and a fixed confirmation reference. It cannot
send through Resend or to the client. Ten mocked diagnostic checks and its
TypeScript check passed; Vercel built it successfully. A read-only authenticated
metadata check verified the full approved payload before sending.

After explicit user approval, exactly one request was sent, reference
`OLEA-HTTPS-20261210-01`, to and Reply-To `nikhilbajantri86@gmail.com`, using the
actual Olea `_url`, documented JSON controls and unchanged 8-second deadline.
Measured result: DNS 33 ms, TCP 38 ms, verified TLS 49 ms, then
`headers_timeout` at 8,008 ms; HTTP status was unavailable and outcome `unknown`.
There was no response body to classify as activation, CAPTCHA, JSON rejection or
acceptance. This localizes the observed failure to waiting for the HTTP response
headers after connection establishment, without proving the provider's internal
cause or whether it processed the submission. No automatic retry occurred.

No supported functional correction has been established. Do not change production
transport, recipient, flags or DNS based on these results, and do not merely extend
the timeout. A support report was prepared at `/tmp/olea-formsubmit-support-report.txt`
but not sent; external communication requires user authorization. Provider guidance
or new response evidence is needed before another live send is useful.

Verification rerun for this investigation: all 34 application mocked tests, lint,
TypeScript and the production-CMS build passed. Application behavior and Resend
configuration remain unchanged; FormSubmit is still not enabled for production.
