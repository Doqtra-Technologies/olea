import { randomUUID } from "node:crypto";
import { enquiryFault, type EnquiryFault } from "./enquiry-fault";

type Email = { subject: string; replyTo: string; text: string };
export type Outcome = "accepted" | "rejected" | "unknown" | "unavailable";
export type Provider = "resend" | "formsubmit";
// The provider whose attempt produced the final outcome.
export type EmailResult = { outcome: Outcome; provider: Provider };

const recipient = "booking@oleasocial.co.uk";
const formUrl = "https://www.oleasocial.co.uk/private-dining";
const timeoutMs = 8_000;

function record(provider: Provider, outcome: Outcome, correlationId: string, status?: number, fault?: EnquiryFault) {
  // Never log response bodies or exception messages: they can contain customer data or credentials.
  console.info(JSON.stringify({ event: "enquiry_email", provider, outcome, correlationId, status, fault }));
  return outcome;
}

async function attempt(
  provider: Provider,
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  correlationId: string,
): Promise<Outcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let status: number | undefined;
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
      redirect: "error",
      cache: "no-store",
    });
    status = response.status;
    if (!response.ok) {
      // A 5xx/408 may follow an accepted send. Do not automatically send another email.
      const rejected = status >= 400 && status < 500 && status !== 408 && status !== 409;
      return record(provider, rejected ? "rejected" : "unknown", correlationId, status);
    }
    const data: unknown = await response.json();
    if (typeof data !== "object" || data === null) {
      return record(provider, "unknown", correlationId, status);
    }
    const result = data as Record<string, unknown>;
    if (provider === "resend") {
      return record(provider, typeof result.id === "string" && result.id.trim() ? "accepted" : "unknown", correlationId, status);
    }
    // FormSubmit can return application errors with HTTP 200. Never use truthiness ("false" is truthy).
    const activationRequired = typeof result.message === "string" && /activat|confirm.*email/i.test(result.message);
    if (result.success === false || result.success === "false" || activationRequired) {
      return record(provider, "rejected", correlationId, status);
    }
    return record(provider, result.success === true || result.success === "true" ? "accepted" : "unknown", correlationId, status);
  } catch {
    return record(provider, "unknown", correlationId, status);
  } finally {
    // Covers response-body reads as well as waiting for the response headers.
    clearTimeout(timer);
  }
}

export async function sendEnquiryEmail(email: Email, correlationId: string = randomUUID()): Promise<EmailResult> {
  const fault = enquiryFault();
  // Activation is an operator attestation; FormSubmit exposes no documented activation-check API.
  const formsubmitReady = process.env.FORMSUBMIT_PRIMARY_ENABLED === "true" &&
    process.env.FORMSUBMIT_ACTIVATION_CONFIRMED === "true" &&
    process.env.FORMSUBMIT_ALLOW_NO_CAPTCHA === "true";
  let primary: Outcome;
  if (fault === "formsubmit_reject" || fault === "formsubmit_timeout") {
    // Staging fault injection: the outcome is simulated and FormSubmit is never contacted.
    primary = record("formsubmit", fault === "formsubmit_reject" ? "rejected" : "unknown", correlationId, undefined, fault);
  } else {
    primary = formsubmitReady
      ? await attempt("formsubmit", `https://formsubmit.co/ajax/${recipient}`, {}, {
          name: "Olea Social group booking enquiry",
          email: email.replyTo,
          _replyto: email.replyTo,
          _subject: email.subject,
          message: email.text,
          _url: formUrl,
          // Server-to-server requests cannot complete an interactive challenge.
          // Explicit opt-in above; route validation, honeypot and rate limit run first.
          _captcha: "false",
        }, correlationId)
      : record("formsubmit", "unavailable", correlationId);
  }

  if (primary === "accepted" || primary === "unknown") return { outcome: primary, provider: "formsubmit" };

  if (fault === "resend_fail") {
    return { outcome: record("resend", "rejected", correlationId, undefined, fault), provider: "resend" };
  }
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) return { outcome: record("resend", "unavailable", correlationId), provider: "resend" };
  const outcome = await attempt("resend", "https://api.resend.com/emails", { Authorization: `Bearer ${apiKey}` }, {
    from: "Olea Social <bookings@mail.oleasocial.co.uk>",
    to: [recipient],
    reply_to: email.replyTo,
    subject: email.subject,
    text: email.text,
  }, correlationId);
  return { outcome, provider: "resend" };
}
