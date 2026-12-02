import { NextResponse } from "next/server";
import { webhookSecret } from "@/lib/config";
import { signBody } from "@/lib/verify";
import { ingestWebhook } from "@/lib/store";

// Playground composer endpoint.
//
// The browser sends a raw event body it composed. The server signs that
// exact body with the configured webhook secret, then runs it through
// the same ingest path as a real delivery (POST /api/webhook). With
// { tamper: true } the server changes exactly one character of the body
// AFTER signing, so the signature no longer matches and verification
// fails — demonstrating that HMAC catches any post-signing change.
//
// Signing-oracle discipline (same rule the auditor set for the webhook
// POST): this response NEVER returns a signature — neither the expected
// one nor the presented one. The body here is caller-chosen and the
// server signs it, so the presented signature IS a valid signature for
// that body; returning it would let anyone obtain a valid signature
// for an arbitrary payload and replay it to POST /api/webhook. The
// response carries only the verification outcome and the exact body
// that was verified. For the same reason the feed (GET /api/webhook)
// blanks the stored signature of compose entries.

export const dynamic = "force-dynamic";

const MAX_BODY = 16384;

function flipOneChar(body: string): string {
  // Change the last lowercase letter of the payload-ish tail — any single
  // character change invalidates the signature; this one stays readable.
  for (let i = body.length - 1; i >= 0; i--) {
    const c = body[i];
    if (c >= "a" && c <= "z") {
      const flipped = c === "z" ? "a" : String.fromCharCode(c.charCodeAt(0) + 1);
      return body.slice(0, i) + flipped + body.slice(i + 1);
    }
  }
  return body + " ";
}

export async function POST(req: Request) {
  let parsed: unknown;
  try {
    parsed = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON body" }, { status: 400 });
  }
  const { body, tamper } = (parsed ?? {}) as { body?: unknown; tamper?: unknown };
  if (typeof body !== "string" || body.length === 0) {
    return NextResponse.json({ ok: false, error: "body must be a non-empty string" }, { status: 400 });
  }
  if (body.length > MAX_BODY) {
    return NextResponse.json({ ok: false, error: "body too large" }, { status: 413 });
  }

  const { secret, source } = webhookSecret();
  const signature = signBody(secret, body);
  const sentBody = tamper === true ? flipOneChar(body) : body;
  const { entry } = ingestWebhook(secret, sentBody, signature, "compose");
  return NextResponse.json({
    ok: true,
    valid: entry.valid,
    event: entry.event,
    sentBody,
    tampered: tamper === true,
    secretSource: source,
    stored: true,
  });
}
