import { randomUUID } from "node:crypto";
import { enquiryFault, type EnquiryFault } from "./enquiry-fault";

type Email = { subject: string; replyTo: string; text: string };
export type Outcome = "accepted" | "rejected" | "unknown" | "unavailable";
export type Provider = "mailgun" | "resend";
// The provider whose attempt produced the final outcome.
export type EmailResult = { outcome: Outcome; provider: Provider };

const recipient = "booking@oleasocial.co.uk";
const timeoutMs = 8_000;
// Mailgun's EU and US API hosts. A sending domain only answers on the host of the region it was created in.
const mailgunBases: ReadonlySet<string> = new Set(["https://api.eu.mailgun.net", "https://api.mailgun.net"]);
// The sending domain goes into the request path and the From address, so it must be a plain host name.
const domainPattern = /^[a-z\d-]+(\.[a-z\d-]+)+$/i;

// A prepared request body. FormData carries no type of its own: fetch writes the multipart boundary into Content-Type.
type Body = { content: string; type: "application/json" } | { content: FormData; type?: undefined };

function record(provider: Provider, outcome: Outcome, correlationId: string, status?: number, fault?: EnquiryFault) {
  // Never log response bodies or exception messages: they can contain customer data or credentials.
  console.info(JSON.stringify({ event: "enquiry_email", provider, outcome, correlationId, status, fault }));
  return outcome;
}

async function attempt(
  provider: Provider,
  url: string,
  headers: Record<string, string>,
  body: Body,
  correlationId: string,
): Promise<Outcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let status: number | undefined;
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { ...(body.type ? { "Content-Type": body.type } : {}), Accept: "application/json", ...headers },
      body: body.content,
      signal: controller.signal,
      redirect: "error",
      cache: "no-store",
    });
    status = response.status;
    if (!response.ok) {
      // A 5xx/408/409 may follow an accepted send. Do not automatically send another email.
      const rejected = status >= 400 && status < 500 && status !== 408 && status !== 409;
      return record(provider, rejected ? "rejected" : "unknown", correlationId, status);
    }
    const data: unknown = await response.json();
    // Both providers answer an accepted send with the message's id. Anything else is not proof of acceptance.
    const id = typeof data === "object" && data !== null ? (data as Record<string, unknown>).id : undefined;
    return record(provider, typeof id === "string" && id.trim() ? "accepted" : "unknown", correlationId, status);
  } catch {
    return record(provider, "unknown", correlationId, status);
  } finally {
    // Covers response-body reads as well as waiting for the response headers.
    clearTimeout(timer);
  }
}

type MailgunConfig = { apiKey: string; domain: string; base: string };

// Mailgun is used only when switched on and fully configured; otherwise no request is made and Resend is used.
function mailgunConfig(): MailgunConfig | null {
  if (process.env.MAILGUN_PRIMARY_ENABLED !== "true") return null;
  const apiKey = process.env.MAILGUN_API_KEY?.trim();
  const domain = process.env.MAILGUN_DOMAIN?.trim().toLowerCase();
  const base = process.env.MAILGUN_API_BASE;
  if (!apiKey || !domain || !domainPattern.test(domain) || !base || !mailgunBases.has(base)) return null;
  return { apiKey, domain, base };
}

function sendViaMailgun({ apiKey, domain, base }: MailgunConfig, email: Email, correlationId: string) {
  const form = new FormData();
  form.set("from", `Olea Social <bookings@${domain}>`);
  form.set("to", recipient);
  // The subject holds the customer's name: keep it on one line so it can only ever be the Subject header.
  form.set("subject", email.subject.replace(/[\r\n]+/g, " "));
  form.set("text", email.text);
  form.set("h:Reply-To", email.replyTo);
  // No tracking: no tracking pixel, links are not rewritten, and Mailgun keeps no open or click data.
  for (const option of ["o:tracking", "o:tracking-clicks", "o:tracking-opens"]) form.set(option, "no");
  // No o:tag or v: variables: they would copy customer data into Mailgun's logs and events.
  const authorization = `Basic ${Buffer.from(`api:${apiKey}`).toString("base64")}`;
  return attempt("mailgun", `${base}/v3/${domain}/messages`, { Authorization: authorization }, { content: form }, correlationId);
}

export async function sendEnquiryEmail(email: Email, correlationId: string = randomUUID()): Promise<EmailResult> {
  const fault = enquiryFault();
  let primary: Outcome;
  if (fault === "mailgun_reject" || fault === "mailgun_timeout") {
    // Staging fault injection: the outcome is simulated and Mailgun is never contacted.
    primary = record("mailgun", fault === "mailgun_reject" ? "rejected" : "unknown", correlationId, undefined, fault);
  } else {
    const mailgun = mailgunConfig();
    primary = mailgun ? await sendViaMailgun(mailgun, email, correlationId) : record("mailgun", "unavailable", correlationId);
  }

  // Mailgun has no idempotency key: an unknown result may still have been delivered, so it is never sent again.
  if (primary === "accepted" || primary === "unknown") return { outcome: primary, provider: "mailgun" };

  if (fault === "resend_fail") {
    return { outcome: record("resend", "rejected", correlationId, undefined, fault), provider: "resend" };
  }
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) return { outcome: record("resend", "unavailable", correlationId), provider: "resend" };
  const outcome = await attempt("resend", "https://api.resend.com/emails", { Authorization: `Bearer ${apiKey}` }, {
    type: "application/json",
    content: JSON.stringify({
      from: "Olea Social <bookings@mail.oleasocial.co.uk>",
      to: [recipient],
      reply_to: email.replyTo,
      subject: email.subject,
      text: email.text,
    }),
  }, correlationId);
  return { outcome, provider: "resend" };
}
