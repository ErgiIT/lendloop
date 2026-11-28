/**
 * HMAC-SHA256 request signing, shared by both directions:
 *   Convex -> n8n   (we sign, n8n verifies)
 *   n8n -> Convex   (n8n signs, convex/http.ts verifies; phase 4)
 *
 * What is signed: `${timestamp}.${rawBody}`
 *   - timestamp: unix seconds, sent in X-LendLoop-Timestamp
 *   - signature: lowercase hex, sent in X-LendLoop-Signature
 *
 * Signing the timestamp together with the body means an attacker can't take an
 * old (validly signed) request and replay it later with a fresh timestamp: the
 * signature would no longer match. The receiver rejects timestamps older than
 * the tolerance window (5 minutes).
 *
 * Uses Web Crypto (crypto.subtle), which exists in the default Convex runtime,
 * so no "use node" is needed. Pure functions: no db, no env, easy to test.
 */

export const TIMESTAMP_HEADER = "X-LendLoop-Timestamp";
export const SIGNATURE_HEADER = "X-LendLoop-Signature";
export const DEFAULT_TOLERANCE_SECONDS = 5 * 60;

const encoder = new TextEncoder();

/** HMAC-SHA256(secret, message) as lowercase hex. */
export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Headers to send with `rawBody`. Sign the exact string you send. */
export async function signRequest(
  secret: string,
  rawBody: string,
  nowSeconds: number,
): Promise<{ timestamp: string; signature: string }> {
  const timestamp = String(Math.floor(nowSeconds));
  const signature = await hmacSha256Hex(secret, `${timestamp}.${rawBody}`);
  return { timestamp, signature };
}

/**
 * Compare two strings without returning early on the first different
 * character. A normal `===` stops at the first mismatch, so its timing leaks
 * how many leading characters were right, which lets an attacker guess a
 * signature byte by byte. The Convex runtime has no crypto.timingSafeEqual,
 * so this is the usual XOR-accumulate loop.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false; // lengths are public (always 64 hex chars)
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export type VerifyResult = { ok: true } | { ok: false; reason: string };

/** Check a signed request. Returns a reason on failure (for logs, not for the caller). */
export async function verifySignature(args: {
  secret: string;
  timestamp: string | null;
  signature: string | null;
  rawBody: string;
  nowSeconds: number;
  toleranceSeconds?: number;
}): Promise<VerifyResult> {
  const { secret, timestamp, signature, rawBody, nowSeconds } = args;
  const tolerance = args.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;

  if (!timestamp || !signature) return { ok: false, reason: "missing signature headers" };
  if (!/^\d+$/.test(timestamp)) return { ok: false, reason: "bad timestamp" };
  if (Math.abs(nowSeconds - Number(timestamp)) > tolerance) {
    return { ok: false, reason: "timestamp outside tolerance window" };
  }

  const expected = await hmacSha256Hex(secret, `${timestamp}.${rawBody}`);
  if (!constantTimeEqual(expected, signature.toLowerCase())) {
    return { ok: false, reason: "signature mismatch" };
  }
  return { ok: true };
}
