// Fault injection for testing the enquiry flow locally and on staging: set ENQUIRY_FAULT to simulate one failure.
// Ignored when VERCEL_ENV is "production", so a stray value in Production settings changes nothing.
export type EnquiryFault = "formsubmit_reject" | "formsubmit_timeout" | "resend_fail" | "db_fail" | "mark_fail";

const faults: ReadonlySet<string> = new Set<EnquiryFault>([
  "formsubmit_reject", // FormSubmit answers with a rejection (no request is made), so Resend is tried
  "formsubmit_timeout", // FormSubmit's result is unknown (no request is made), so nothing else is sent
  "resend_fail", // Resend answers with a rejection (no request is made)
  "db_fail", // the enquiry can't be saved (no database call is made)
  "mark_fail", // the email result can't be recorded, so the row stays pending (no database call is made)
]);

export function enquiryFault(): EnquiryFault | null {
  if (process.env.VERCEL_ENV === "production") return null;
  const value = process.env.ENQUIRY_FAULT?.trim() ?? "";
  return faults.has(value) ? (value as EnquiryFault) : null;
}
