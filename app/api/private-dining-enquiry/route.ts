import { randomUUID } from "node:crypto";
import { sendEnquiryEmail } from "../../../lib/enquiry-email";
// Relative paths (not "@/") so tests/enquiry.test.mjs can stub these modules.
import { claimSend, markNotification, saveEnquiry } from "../../../lib/enquiry-store";

export const maxDuration = 30;

type Enquiry = {
  bookingOption: string;
  date: string;
  guests: number;
  startTime: string;
  eventType: string;
  firstName: string;
  lastName: string;
  mobile: string;
  email: string;
  message: string;
  website: string;
};

const allowedBookingOptions = new Set([
  "Group booking",
  "Semi-private dining",
  "Private dining",
  "Full restaurant hire",
]);
const allowedEventTypes = new Set(["On-Premise", "Off-Premise"]);
// Made by the form once per fill and resent on retries, so an enquiry is stored and emailed once.
const submissionIdPattern = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const rateLimitWindowMs = 10 * 60 * 1000;
const rateLimitMax = 5;
const recentSubmissions = new Map<string, { count: number; resetAt: number }>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readString(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length > 0 && normalized.length <= maxLength ? normalized : null;
}

function isValidDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

type FieldErrors = Partial<Record<keyof Enquiry, string>>;

function parseEnquiry(
  value: unknown,
): { enquiry: Enquiry; submissionId?: string } | { fieldErrors: FieldErrors } | null {
  if (!isRecord(value)) return null;

  const bookingOption = readString(value.bookingOption, 40);
  const date = readString(value.date, 10);
  const startTime = readString(value.startTime, 5);
  const eventType = value.eventType === undefined ? "On-Premise" : readString(value.eventType, 20);
  const firstName = readString(value.firstName, 80);
  const lastName = readString(value.lastName, 80);
  const mobile = typeof value.mobile === "string" ? value.mobile.trim() : "";
  const email = readString(value.email, 254);
  const message = typeof value.message === "string" ? value.message.trim() : null;
  const guests = Number(value.guests);

  if (typeof value.website !== "string") return null;
  // Pages from before this field existed send none, and the server makes one. Anything else must be a UUID v4.
  const submissionId = value.submissionId;
  if (submissionId !== undefined && (typeof submissionId !== "string" || !submissionIdPattern.test(submissionId))) {
    return null;
  }

  const fieldErrors: FieldErrors = {};
  if (!bookingOption || !allowedBookingOptions.has(bookingOption)) {
    fieldErrors.bookingOption = "Please choose a booking option.";
  }
  if (!date || !isValidDate(date)) fieldErrors.date = "Please enter a valid date.";
  if (
    !startTime ||
    !/^\d{2}:\d{2}$/.test(startTime) ||
    Number(startTime.slice(0, 2)) > 23 ||
    Number(startTime.slice(3, 5)) > 59
  ) {
    fieldErrors.startTime = "Please enter a valid start time.";
  }
  if (!eventType || !allowedEventTypes.has(eventType)) fieldErrors.eventType = "Please choose a type of event.";
  if (!firstName) fieldErrors.firstName = "Please enter your first name.";
  if (!lastName) fieldErrors.lastName = "Please enter your last name.";
  if (mobile.length > 40) fieldErrors.mobile = "Please enter a shorter mobile number.";
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fieldErrors.email = "Please enter a valid email address.";
  if (!Number.isInteger(guests) || guests < 1 || guests > 500) {
    fieldErrors.guests = "Please enter between 1 and 500 people.";
  }
  if (message === null || message.length > 300) fieldErrors.message = "Please keep your message to 300 characters.";

  if (
    Object.keys(fieldErrors).length > 0 ||
    !bookingOption ||
    !date ||
    !startTime ||
    !eventType ||
    !firstName ||
    !lastName ||
    !email ||
    message === null
  ) {
    return { fieldErrors };
  }

  return {
    enquiry: {
      bookingOption,
      date,
      guests,
      startTime,
      eventType,
      firstName,
      lastName,
      mobile,
      email,
      message,
      website: value.website,
    },
    submissionId: submissionId?.toLowerCase(),
  };
}

function isRateLimited(request: Request) {
  const now = Date.now();
  const address =
    request.headers.get("x-real-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown";
  const current = recentSubmissions.get(address);

  if (!current || current.resetAt <= now) {
    recentSubmissions.set(address, { count: 1, resetAt: now + rateLimitWindowMs });
    if (recentSubmissions.size > 1000) {
      for (const [key, value] of recentSubmissions) {
        if (value.resetAt <= now) recentSubmissions.delete(key);
      }
    }
    return false;
  }

  if (current.count >= rateLimitMax) return true;

  current.count += 1;
  return false;
}

export async function POST(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    return Response.json({ error: "Invalid request." }, { status: 415 });
  }

  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > 10_000) {
    return Response.json({ error: "Enquiry is too large." }, { status: 413 });
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }

  const parsed = parseEnquiry(payload);
  if (!parsed || "fieldErrors" in parsed) {
    return Response.json(
      { error: "Please check the required enquiry details.", fieldErrors: parsed?.fieldErrors ?? {} },
      { status: 400 },
    );
  }
  const { enquiry } = parsed;

  if (enquiry.website) {
    return Response.json({ message: "Enquiry received." });
  }

  if (isRateLimited(request)) {
    return Response.json(
      { error: "Too many enquiries. Please try again later or call us." },
      { status: 429 },
    );
  }

  const fullName = `${enquiry.firstName} ${enquiry.lastName}`;
  const emailText = [
    "New private dining enquiry from the Olea Social website",
    "",
    `Booking option: ${enquiry.bookingOption}`,
    `Date: ${enquiry.date}`,
    `Number of people: ${enquiry.guests}`,
    `Start time: ${enquiry.startTime}`,
    `Type of event: ${enquiry.eventType}`,
    "",
    `Name: ${fullName}`,
    `Mobile: ${enquiry.mobile || "(Not provided)"}`,
    `Email: ${enquiry.email}`,
    "",
    "Message:",
    enquiry.message || "(No message provided)",
  ].join("\n");

  const correlationId = randomUUID();
  const submissionId = parsed.submissionId ?? randomUUID();
  console.info(
    JSON.stringify({ event: "enquiry_received", correlationId, submissionIdFrom: parsed.submissionId ? "client" : "server" }),
  );

  // Save before any email: the customer is told "received" only once the enquiry is stored.
  const saved = await saveEnquiry(enquiry, submissionId, correlationId);
  if (saved.status === "error") {
    return Response.json(
      { code: "ENQUIRY_NOT_SAVED", error: "We couldn't save your enquiry. Please call us." },
      { status: 503 },
    );
  }

  // Sent, unconfirmed and failed rows already have their email result (an unconfirmed send is never repeated).
  // A pending row is emailed by the one request that claims it, even when retries arrive together.
  const id = saved.status === "created" ? saved.id : saved.row.id;
  const pending = saved.status === "created" || saved.row.notification_status === "pending";
  if (pending && (await claimSend(id, correlationId)) === "claimed") {
    const result = await sendEnquiryEmail(
      { subject: `Private dining enquiry from ${fullName}`, replyTo: enquiry.email, text: emailText },
      correlationId,
    );
    // If recording fails the row stays pending, which the team sees as needing attention after 5 minutes.
    await markNotification(id, result.outcome, result.provider, correlationId);
  }

  // Once saved, the customer always gets success; email problems are flagged on the row for the team.
  return Response.json({ message: "Thank you. Your enquiry has been received." });
}
