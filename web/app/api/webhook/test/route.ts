import { NextResponse } from "next/server";
import { CORE, webhookSecret } from "@/lib/config";
import { signBody } from "@/lib/verify";
import { ingestWebhook } from "@/lib/store";

// Server-side signed self-test.
//
// Builds a sample axon event, signs it with the configured webhook
// secret *on the server*, then runs it through the exact same ingest
// path as a real daemon delivery (POST /api/webhook). This exists for
// serverless deployments: the in-memory feed may live on another
// instance, but this response always proves HMAC verification live.

export const dynamic = "force-dynamic";

export async function POST() {
  const { secret, source } = webhookSecret();
  const event = {
    id: 900000 + Math.floor(Math.random() * 9999),
    topic: "vault.tick",
    source: CORE,
    payload: "web-ui-selftest",
    height: 0,
    pending: [] as number[],
  };
  const rawBody = JSON.stringify(event);
  const signature = signBody(secret, rawBody);
  const { entry } = ingestWebhook(secret, rawBody, signature, "test");
  return NextResponse.json({
    valid: entry.valid,
    expectedSig: entry.expectedSig,
    receivedSig: entry.receivedSig,
    event: entry.event,
    secretSource: source,
    stored: true,
    selfTest: true,
  });
}
