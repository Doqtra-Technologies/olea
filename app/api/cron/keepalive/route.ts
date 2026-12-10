import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
// Relative path (not "@/") so tests/enquiry.test.mjs can stub this module.
import { pingStore } from "../../../../lib/enquiry-store";

// Keepalive for the Free-plan Supabase project, which pauses after a week without activity; while paused,
// every enquiry would fail to save. Vercel Cron calls this daily (vercel.json, production deployments only)
// with GET and `Authorization: Bearer ${CRON_SECRET}`. One read, no writes, no data in the response.
// The database read has an 8s deadline (deadlinesMs.keepalive), inside this limit.
export const maxDuration = 10;

const noStore = { "Cache-Control": "no-store" };

// Both sides are hashed to equal-length digests, so the comparison takes the same time whatever was sent.
const digest = (value: string) => createHash("sha256").update(value).digest();

function rejection(header: string | null): string | null {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return "not_configured";
  if (header === null) return "missing_token";
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`)) ? null : "wrong_token";
}

export async function GET(request: Request) {
  // Reading the request first also keeps Next from prerendering this handler at build time.
  const header = request.headers.get("authorization");
  const correlationId = randomUUID();

  const refused = rejection(header);
  if (refused) {
    console.error(JSON.stringify({ event: "enquiry_keepalive", outcome: "unauthorized", reason: refused, correlationId }));
    return Response.json({ error: "Unauthorized" }, { status: 401, headers: noStore });
  }

  const result = await pingStore();
  if (!result.ok) {
    const { reason, code, status } = result;
    console.error(JSON.stringify({ event: "enquiry_keepalive", outcome: "error", reason, code, status, correlationId }));
    return Response.json({ ok: false }, { status: 503, headers: noStore });
  }

  console.info(JSON.stringify({ event: "enquiry_keepalive", outcome: "ok", correlationId }));
  return Response.json({ ok: true }, { headers: noStore });
}
