import { NextResponse } from "next/server";
import { webhookSecret } from "@/lib/config";
import { ingestWebhook, listEntries } from "@/lib/store";

// Live webhook receiver + verifier for axon daemon deliveries.
//
// POST: verifies X-Axon-Signature (HMAC-SHA256 over the raw body) in
// constant time and stores the delivery in the in-memory ring buffer.
// SECURITY: the response never contains the locally computed expected
// signature — returning it would be a signing oracle (an attacker could
// read the expected signature for an arbitrary body and replay it as a
// "valid" delivery). The expected signature is only ever returned by
// POST /api/webhook/test, whose body is a fixed server-side sample.
// Invalid deliveries are still stored (they show as INVALID in the
// feed) but answered with HTTP 401, per webhook convention.
// GET: returns the buffered feed for this server instance, with the
// expected signatures stripped for the same reason — and the stored
// signature of compose entries blanked, because for a caller-chosen
// body the server-generated signature would be a signing oracle.

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 16384;

export async function POST(req: Request) {
  const rawBody = await req.text();
  if (rawBody.length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "payload too large" }, { status: 413 });
  }
  const { secret, source } = webhookSecret();
  const { entry } = ingestWebhook(secret, rawBody, req.headers.get("x-axon-signature"));
  return NextResponse.json(
    {
      valid: entry.valid,
      receivedSig: entry.receivedSig,
      event: entry.event,
      secretSource: source,
      stored: true,
    },
    { status: entry.valid ? 200 : 401 },
  );
}

export async function GET() {
  const { source } = webhookSecret();
  const entries = listEntries().map(({ expectedSig: _stripped, origin, ...rest }) =>
    origin === "compose" ? { ...rest, receivedSig: "" } : rest,
  );
  return NextResponse.json({
    entries,
    secretSource: source,
    note: "In-memory per-instance buffer (max 20). On serverless platforms it is ephemeral and may be empty on a cold instance; the POST response and the UI self-test always show the verification result directly.",
  });
}
