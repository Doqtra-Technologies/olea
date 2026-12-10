"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { ENQUIRY_FIRST_NAME, ENQUIRY_SENT_FLAG } from "@/components/private-dining-thank-you";

type PrivateDiningEnquiryFormProps = {
  phone: string;
};

type FieldName =
  | "bookingOption"
  | "eventType"
  | "date"
  | "guests"
  | "startTime"
  | "firstName"
  | "lastName"
  | "mobile"
  | "email"
  | "message";

type FieldErrors = Partial<Record<FieldName, string>>;
type Status = "idle" | "sending" | "error";

const inputStyles =
  "mt-2 min-h-14 w-full border border-forest-800/15 bg-cream px-4 py-3 font-display text-base text-ink placeholder:text-ink/45 focus:border-brass focus:outline-none focus:ring-2 focus:ring-brass/40 aria-invalid:border-2 aria-invalid:border-terracotta disabled:cursor-not-allowed disabled:opacity-70";

const labelStyles = "block font-mono text-xs text-white/85";

// A UUID v4 per enquiry. A retry with exactly the same values resends it, so the server stores and
// emails that enquiry only once; once any field changes it is a different enquiry with a new ID.
// randomUUID needs a secure context and a recent browser; getRandomValues covers the rest. Without
// either the request goes without one and the server makes its own.
function createSubmissionId(): string | undefined {
  const browserCrypto = globalThis.crypto;
  if (typeof browserCrypto?.randomUUID === "function") return browserCrypto.randomUUID();
  if (typeof browserCrypto?.getRandomValues !== "function") return undefined;
  const bytes = browserCrypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function PrivateDiningEnquiryForm({ phone }: PrivateDiningEnquiryFormProps) {
  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  // The last attempt's exact values and the submission ID they were sent with.
  const lastAttempt = useRef<{ values: string; submissionId: string | undefined } | null>(null);
  const router = useRouter();

  const phoneLink = (
    <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} className="text-brass underline underline-offset-4 hover:text-brass-dark">
      {phone}
    </a>
  );

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status === "sending") return;

    // Read the values before the fieldset is disabled; disabled fields are left out of FormData.
    const payload = Object.fromEntries(new FormData(event.currentTarget).entries());
    // Identical values: a retry of the same enquiry, same ID. Any field changed: a new ID, so a stored
    // enquiry and its email always carry the values that were sent with that ID.
    const values = JSON.stringify(payload);
    if (lastAttempt.current?.values !== values) lastAttempt.current = { values, submissionId: createSubmissionId() };
    const { submissionId } = lastAttempt.current;
    setStatus("sending");
    setFieldErrors({});

    try {
      const response = await fetch("/api/private-dining-enquiry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, submissionId }),
      });

      if (!response.ok) {
        // Includes 503 ENQUIRY_NOT_SAVED. The values stay in the form; retrying them unchanged reuses the submission ID.
        if (response.status === 400) {
          const result: { fieldErrors?: FieldErrors } = await response.json().catch(() => ({}));
          setFieldErrors(result.fieldErrors ?? {});
        }
        setStatus("error");
        return;
      }

      // Saved. A later enquiry from this form is a new submission.
      lastAttempt.current = null;

      // Hand the first name over in sessionStorage, never the URL, so no personal data reaches analytics.
      try {
        sessionStorage.setItem(ENQUIRY_FIRST_NAME, String(payload.firstName ?? "").trim());
        sessionStorage.setItem(ENQUIRY_SENT_FLAG, "1");
      } catch {
        // Storage blocked: the thank-you page still loads, just without the name or event.
      }
      // Status stays "sending" so the form remains locked while the thank-you page loads.
      router.push("/private-dining/thank-you");
    } catch {
      // The server may have saved the enquiry before the connection was lost. Retrying the same values
      // is safe: they carry the same submission ID, so the enquiry can't be stored or emailed twice.
      setStatus("error");
    }
  }

  function clearFieldError(name: string) {
    if (name in fieldErrors) {
      setFieldErrors((current) => {
        const next = { ...current };
        delete next[name as FieldName];
        return next;
      });
    }
  }

  function fieldProps(name: FieldName) {
    const error = fieldErrors[name];
    return {
      name,
      "aria-invalid": error ? true : undefined,
      "aria-describedby": error ? `enquiry-${name}-error` : undefined,
    };
  }

  function fieldError(name: FieldName) {
    const error = fieldErrors[name];
    if (!error) return null;
    return (
      <span id={`enquiry-${name}-error`} className="mt-2 block font-mono text-xs text-cream">
        <span aria-hidden="true" className="mr-1.5 inline-block size-2 rounded-full bg-terracotta" />
        {error}
      </span>
    );
  }

  const isSending = status === "sending";

  return (
    <form
      onSubmit={handleSubmit}
      onChange={(event) => clearFieldError((event.target as unknown as HTMLInputElement).name)}
      aria-busy={isSending}
    >
      <fieldset disabled={isSending} className="grid min-w-0 gap-8">
        <fieldset className="grid min-w-0 gap-5">
          <legend className="eyebrow mb-5 text-brass">Booking details</legend>
          <div className="grid gap-5 sm:grid-cols-2">
            <label className={labelStyles}>
              Booking option
              <select {...fieldProps("bookingOption")} defaultValue="" required className={inputStyles}>
                <option value="" disabled>
                  Booking option
                </option>
                <option>Group booking</option>
                <option>Semi-private dining</option>
                <option>Private dining</option>
                <option>Full restaurant hire</option>
              </select>
              {fieldError("bookingOption")}
            </label>
            <label className={labelStyles}>
              Type of event
              <select {...fieldProps("eventType")} defaultValue="On-Premise" required className={inputStyles}>
                <option>On-Premise</option>
                <option>Off-Premise</option>
              </select>
              {fieldError("eventType")}
            </label>
            <label className={labelStyles}>
              Date
              <input {...fieldProps("date")} type="date" required className={inputStyles} />
              {fieldError("date")}
            </label>
            <label className={labelStyles}>
              Number of people
              <input
                {...fieldProps("guests")}
                type="number"
                min="1"
                max="500"
                required
                placeholder="Number of people"
                className={inputStyles}
              />
              {fieldError("guests")}
            </label>
            <label className={labelStyles}>
              Start time
              <input {...fieldProps("startTime")} type="time" defaultValue="12:00" required className={inputStyles} />
              {fieldError("startTime")}
            </label>
          </div>
        </fieldset>

        <fieldset className="grid min-w-0 gap-5">
          <legend className="eyebrow mb-5 text-brass">Personal details</legend>
          <div className="grid gap-5 sm:grid-cols-2">
            <label className={labelStyles}>
              First name
              <input
                {...fieldProps("firstName")}
                autoComplete="given-name"
                required
                maxLength={80}
                placeholder="First name"
                className={inputStyles}
              />
              {fieldError("firstName")}
            </label>
            <label className={labelStyles}>
              Last name
              <input
                {...fieldProps("lastName")}
                autoComplete="family-name"
                required
                maxLength={80}
                placeholder="Last name"
                className={inputStyles}
              />
              {fieldError("lastName")}
            </label>
            <label className={labelStyles}>
              Mobile number (optional)
              <input
                {...fieldProps("mobile")}
                type="tel"
                autoComplete="tel"
                maxLength={40}
                placeholder="Mobile number"
                className={inputStyles}
              />
              {fieldError("mobile")}
            </label>
            <label className={labelStyles}>
              Email address
              <input
                {...fieldProps("email")}
                type="email"
                autoComplete="email"
                required
                maxLength={254}
                placeholder="Email address"
                className={inputStyles}
              />
              {fieldError("email")}
            </label>
          </div>
          <label className={labelStyles}>
            Message
            <textarea
              {...fieldProps("message")}
              maxLength={300}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              placeholder="Message (300 characters max)"
              rows={5}
              className={`${inputStyles} resize-y`}
            />
            {fieldError("message")}
            <span className="mt-2 block text-right font-mono text-[10px] text-white/60">{message.length}/300</span>
          </label>
        </fieldset>

        <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
          <label>
            Leave this field empty
            <input name="website" type="text" tabIndex={-1} autoComplete="off" />
          </label>
        </div>

        <div>
          {status === "error" ? (
            <p
              role="alert"
              className="mb-6 border-l-4 border-terracotta bg-cream px-5 py-4 text-sm leading-relaxed text-terracotta-deep"
            >
              Sorry, your enquiry couldn&apos;t be sent. Please try again, or call us on {phoneLink}.
            </p>
          ) : null}
          <button
            type="submit"
            className="inline-flex min-h-12 items-center justify-center bg-brass px-8 py-3 font-mono text-[11px] font-medium uppercase tracking-[0.2em] text-on-brass transition-colors hover:bg-brass-dark focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brass disabled:cursor-wait disabled:hover:bg-brass"
          >
            {isSending ? "Sending…" : "Send enquiry"}
          </button>
          {status !== "error" ? (
            <p className="mt-4 min-h-5 text-sm text-white/80">To enquire by phone, call {phoneLink}.</p>
          ) : null}
        </div>
      </fieldset>
    </form>
  );
}
