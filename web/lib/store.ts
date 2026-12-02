import { verifySignature, type VerifyResult } from "./verify";

// In-memory ring buffer of recent webhook deliveries (max 20).
//
// HONEST LIMITATION: this lives in one server process's memory. On
// serverless platforms (Vercel) instances are ephemeral and a GET may be
// served by a different instance than the POST, so the feed can be empty
// even right after a successful delivery. The POST response itself always
// carries the full verification result, and the UI's "Test Signed
// Webhook" button renders that response directly, so verification is
// always demonstrable. Locally (next start) the feed works as expected.

export interface WebhookEntry {
  receivedAt: string; // ISO timestamp
  origin: "post" | "compose" | "test";
  valid: boolean;
  expectedSig: string;
  receivedSig: string;
  event: unknown; // parsed JSON body, or null when unparseable
  id: number | null;
  topic: string | null;
  source: string | null;
  payload: string | null;
}

const MAX_ENTRIES = 20;
const entries: WebhookEntry[] = [];

export function listEntries(): WebhookEntry[] {
  return [...entries];
}

// Shared ingest path used by POST /api/webhook and by the server-side
// self-test route, so both exercise exactly the same verification code.
export function ingestWebhook(
  secret: string,
  rawBody: string,
  signatureHeader: string | null,
  origin: "post" | "compose" | "test" = "post",
): { entry: WebhookEntry; verify: VerifyResult } {
  const verify = verifySignature(secret, rawBody, signatureHeader);
  let event: unknown = null;
  try {
    event = JSON.parse(rawBody);
  } catch {
    event = null;
  }
  const rec = (event ?? {}) as Record<string, unknown>;
  const entry: WebhookEntry = {
    receivedAt: new Date().toISOString(),
    origin,
    valid: verify.valid,
    expectedSig: verify.expected,
    receivedSig: verify.received,
    event,
    id: typeof rec.id === "number" ? rec.id : null,
    topic: typeof rec.topic === "string" ? rec.topic : null,
    source: typeof rec.source === "string" ? rec.source : null,
    payload: typeof rec.payload === "string" ? rec.payload : null,
  };
  entries.unshift(entry);
  if (entries.length > MAX_ENTRIES) entries.length = MAX_ENTRIES;
  return { entry, verify };
}
