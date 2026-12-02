import { createHmac, timingSafeEqual } from "node:crypto";

// HMAC-SHA256 verification for axon webhook deliveries.
// The daemon signs the raw request body and sends
//   X-Axon-Signature: sha256=<hex>
// Verification is constant-time (timingSafeEqual) once lengths match.

export function signBody(secret: string, rawBody: string): string {
  return "sha256=" + createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
}

export interface VerifyResult {
  valid: boolean;
  expected: string; // the signature we computed locally
  received: string; // the signature the sender presented ("" if absent)
}

export function verifySignature(
  secret: string,
  rawBody: string,
  header: string | null | undefined,
): VerifyResult {
  const expected = signBody(secret, rawBody);
  const received = (header ?? "").trim();
  if (!received) return { valid: false, expected, received };
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(received, "utf8");
  if (a.length !== b.length) return { valid: false, expected, received };
  return { valid: timingSafeEqual(a, b), expected, received };
}
