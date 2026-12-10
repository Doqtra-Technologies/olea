import type { Outcome, Provider } from "./enquiry-email";
import { enquiryFault } from "./enquiry-fault";
import { getSupabaseAdmin } from "./supabase-admin";

export type EnquiryInput = {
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
};
export type NotificationStatus = "pending" | "sent" | "unconfirmed" | "failed";
export type StoredEnquiry = { id: string; notification_status: NotificationStatus; send_claimed_at: string | null };
export type SaveResult =
  | { status: "created"; id: string }
  | { status: "duplicate"; row: StoredEnquiry }
  | { status: "error" };
export type ClaimResult = "claimed" | "not_claimed" | "error";

const table = "private_dining_enquiries";

// Each Supabase call has its own deadline. Worst case for one request, with both email attempts:
// insert 4s (times out) + read 2s + claim 2s + FormSubmit 8s + Resend 8s + status 2.5s = 26.5s,
// inside the route's maxDuration of 30s.
// The keepalive has its own, longer deadline: nobody waits on it, and the first query after a quiet day can be slow.
export const deadlinesMs = { insert: 4_000, read: 2_000, claim: 2_000, mark: 2_500, keepalive: 8_000 } as const;

const statusFor: Record<Outcome, NotificationStatus> = {
  accepted: "sent",
  unknown: "unconfirmed",
  rejected: "failed",
  unavailable: "failed",
};
const statuses = new Set<string>(Object.values(statusFor).concat("pending"));

type DbResult = { data: unknown; error: { code?: unknown } | null; status?: number };
const thrown: DbResult = { data: null, error: {}, status: 0 };

function log(failed: boolean, entry: Record<string, unknown>) {
  // Never log rows or PostgREST messages/details: a constraint error's details contain the failing row,
  // i.e. the customer's name, email and message. The Postgres error code and HTTP status are enough.
  const line = JSON.stringify({ event: "enquiry_store", ...entry });
  if (failed) console.error(line);
  else console.info(line);
}

function failure(result: DbResult | "timeout") {
  if (result === "timeout") return { reason: "timeout" };
  const code = typeof result.error?.code === "string" && result.error.code ? result.error.code : undefined;
  return { reason: "db_error", code, status: result.status };
}

// Bounds a Supabase call: aborts the request and stops waiting once the deadline passes.
async function withDeadline(ms: number, run: (signal: AbortSignal) => PromiseLike<DbResult>): Promise<DbResult | "timeout"> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve("timeout");
    }, ms);
  });
  try {
    return await Promise.race([run(controller.signal), deadline]);
  } catch {
    return thrown;
  } finally {
    clearTimeout(timer);
  }
}

function isStoredEnquiry(value: unknown): value is StoredEnquiry {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === "string" &&
    typeof row.notification_status === "string" && statuses.has(row.notification_status) &&
    (row.send_claimed_at === null || typeof row.send_claimed_at === "string");
}

async function readBySubmissionId(submissionId: string, correlationId: string): Promise<StoredEnquiry | null> {
  const result = await withDeadline(deadlinesMs.read, (signal) =>
    getSupabaseAdmin()
      .from(table)
      .select("id, notification_status, send_claimed_at")
      .eq("submission_id", submissionId)
      .abortSignal(signal)
      .maybeSingle(),
  );
  if (result === "timeout" || result.error) {
    log(true, { op: "read", outcome: "error", ...failure(result), correlationId });
    return null;
  }
  return isStoredEnquiry(result.data) ? result.data : null;
}

export async function saveEnquiry(enquiry: EnquiryInput, submissionId: string, correlationId: string): Promise<SaveResult> {
  if (enquiryFault() === "db_fail") {
    log(true, { op: "save", outcome: "error", reason: "fault_db_fail", correlationId });
    return { status: "error" };
  }
  try {
    getSupabaseAdmin();
  } catch {
    log(true, { op: "save", outcome: "error", reason: "not_configured", correlationId });
    return { status: "error" };
  }

  const row = {
    submission_id: submissionId,
    booking_option: enquiry.bookingOption,
    event_date: enquiry.date,
    start_time: enquiry.startTime,
    guests: enquiry.guests,
    event_type: enquiry.eventType,
    first_name: enquiry.firstName,
    last_name: enquiry.lastName,
    email: enquiry.email,
    mobile: enquiry.mobile || null,
    message: enquiry.message || null,
    correlation_id: correlationId,
  };
  // INSERT ... ON CONFLICT (submission_id) DO NOTHING RETURNING id: a stored submission returns no row.
  const inserted = await withDeadline(deadlinesMs.insert, (signal) =>
    getSupabaseAdmin()
      .from(table)
      .upsert(row, { onConflict: "submission_id", ignoreDuplicates: true })
      .select("id")
      .abortSignal(signal),
  );

  if (inserted !== "timeout" && !inserted.error) {
    const created: unknown = Array.isArray(inserted.data) ? inserted.data[0] : undefined;
    if (typeof created === "object" && created !== null && typeof (created as { id?: unknown }).id === "string") {
      log(false, { op: "save", outcome: "created", correlationId });
      return { status: "created", id: (created as { id: string }).id };
    }
    // Nothing inserted: this submission is already stored (a retry or a double submit).
    const existing = await readBySubmissionId(submissionId, correlationId);
    if (existing) {
      log(false, { op: "save", outcome: "duplicate", notificationStatus: existing.notification_status, correlationId });
      return { status: "duplicate", row: existing };
    }
    log(true, { op: "save", outcome: "error", reason: "duplicate_unreadable", correlationId });
    return { status: "error" };
  }

  log(true, { op: "insert", outcome: "error", ...failure(inserted), correlationId });
  // A timeout, lost connection or server error can come after the row was written, so look once before
  // giving up. A 4xx answer (constraint, permission) means nothing was written.
  const ambiguous = inserted === "timeout" || !inserted.status || inserted.status >= 500;
  const existing = ambiguous ? await readBySubmissionId(submissionId, correlationId) : null;
  if (existing) {
    log(false, { op: "save", outcome: "recovered", notificationStatus: existing.notification_status, correlationId });
    return { status: "duplicate", row: existing };
  }
  log(true, { op: "save", outcome: "error", reason: "not_saved", correlationId });
  return { status: "error" };
}

// Takes the right to send this row's email: exactly one caller gets "claimed" while the row is pending and
// unclaimed (or its claim is over 2 minutes old). See claim_private_dining_enquiry_send in the migration.
export async function claimSend(id: string, correlationId: string): Promise<ClaimResult> {
  const result = await withDeadline(deadlinesMs.claim, (signal) =>
    getSupabaseAdmin().rpc("claim_private_dining_enquiry_send", { p_id: id }).abortSignal(signal),
  );
  if (result === "timeout" || result.error) {
    log(true, { op: "claim", outcome: "error", ...failure(result), correlationId });
    return "error";
  }
  const claimed = result.data === true;
  log(false, { op: "claim", outcome: claimed ? "claimed" : "not_claimed", correlationId });
  return claimed ? "claimed" : "not_claimed";
}

// Records the email result. On failure the row stays "pending", which the team sees as needing attention
// once it is over 5 minutes old.
export async function markNotification(id: string, outcome: Outcome, provider: Provider, correlationId: string): Promise<boolean> {
  const notificationStatus = statusFor[outcome];
  if (enquiryFault() === "mark_fail") {
    log(true, { op: "mark", outcome: "error", reason: "fault_mark_fail", notificationStatus, correlationId });
    return false;
  }
  const result = await withDeadline(deadlinesMs.mark, (signal) =>
    getSupabaseAdmin()
      .from(table)
      .update({
        notification_status: notificationStatus,
        notification_provider: provider,
        notified_at: notificationStatus === "sent" ? new Date().toISOString() : null,
      })
      .eq("id", id)
      .select("id")
      .abortSignal(signal),
  );
  if (result === "timeout" || result.error || !Array.isArray(result.data) || result.data.length !== 1) {
    const reason = result === "timeout" || result.error ? failure(result) : { reason: "no_row" };
    log(true, { op: "mark", outcome: "error", ...reason, notificationStatus, correlationId });
    return false;
  }
  log(false, { op: "mark", outcome: notificationStatus, provider, correlationId });
  return true;
}

export type PingResult = { ok: true } | { ok: false; reason: string; code?: string; status?: number };

// The daily keepalive's only database call: read one row id and discard it. A Free-plan Supabase project
// pauses after a week without activity, and while paused every enquiry fails to save. Never writes.
export async function pingStore(): Promise<PingResult> {
  try {
    getSupabaseAdmin();
  } catch {
    return { ok: false, reason: "not_configured" };
  }
  const result = await withDeadline(deadlinesMs.keepalive, (signal) =>
    getSupabaseAdmin().from(table).select("id").limit(1).abortSignal(signal),
  );
  if (result === "timeout" || result.error) return { ok: false, ...failure(result) };
  return { ok: true };
}
