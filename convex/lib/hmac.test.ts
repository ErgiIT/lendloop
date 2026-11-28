import { describe, expect, test } from "vitest";
import { createHmac } from "node:crypto";
import {
  DEFAULT_TOLERANCE_SECONDS,
  constantTimeEqual,
  hmacSha256Hex,
  signRequest,
  verifySignature,
} from "./hmac";

const SECRET = "test-secret-not-a-real-one";
const BODY = JSON.stringify({ loanId: "abc", date: "2026-11-28", status: "sent" });
const NOW = 1_800_000_000; // fixed clock, unix seconds

describe("hmacSha256Hex", () => {
  test("matches Node's crypto (what n8n uses on the other side)", async () => {
    const expected = createHmac("sha256", SECRET).update("123.hello").digest("hex");
    expect(await hmacSha256Hex(SECRET, "123.hello")).toBe(expected);
  });
});

describe("signRequest + verifySignature", () => {
  test("a freshly signed request verifies", async () => {
    const { timestamp, signature } = await signRequest(SECRET, BODY, NOW);
    expect(timestamp).toBe(String(NOW));
    expect(signature).toMatch(/^[0-9a-f]{64}$/);

    const result = await verifySignature({ secret: SECRET, timestamp, signature, rawBody: BODY, nowSeconds: NOW });
    expect(result).toEqual({ ok: true });
  });

  test("an empty body (the GET) signs `${timestamp}.`", async () => {
    const { timestamp, signature } = await signRequest(SECRET, "", NOW);
    expect(signature).toBe(createHmac("sha256", SECRET).update(`${NOW}.`).digest("hex"));
    expect(await verifySignature({ secret: SECRET, timestamp, signature, rawBody: "", nowSeconds: NOW })).toEqual({ ok: true });
  });

  test("a tampered body is rejected", async () => {
    const { timestamp, signature } = await signRequest(SECRET, BODY, NOW);
    const tampered = BODY.replace("sent", "failed");
    const result = await verifySignature({ secret: SECRET, timestamp, signature, rawBody: tampered, nowSeconds: NOW });
    expect(result).toEqual({ ok: false, reason: "signature mismatch" });
  });

  test("the wrong secret is rejected", async () => {
    const { timestamp, signature } = await signRequest("other-secret", BODY, NOW);
    const result = await verifySignature({ secret: SECRET, timestamp, signature, rawBody: BODY, nowSeconds: NOW });
    expect(result.ok).toBe(false);
  });

  test("swapping in a fresh timestamp breaks the signature (no replay with a new time)", async () => {
    const { signature } = await signRequest(SECRET, BODY, NOW - 3600);
    const result = await verifySignature({
      secret: SECRET,
      timestamp: String(NOW),
      signature,
      rawBody: BODY,
      nowSeconds: NOW,
    });
    expect(result).toEqual({ ok: false, reason: "signature mismatch" });
  });

  test("a request older than the tolerance window is rejected", async () => {
    const { timestamp, signature } = await signRequest(SECRET, BODY, NOW - DEFAULT_TOLERANCE_SECONDS - 1);
    const result = await verifySignature({ secret: SECRET, timestamp, signature, rawBody: BODY, nowSeconds: NOW });
    expect(result).toEqual({ ok: false, reason: "timestamp outside tolerance window" });
  });

  test("exactly at the edge of the window is still accepted", async () => {
    const { timestamp, signature } = await signRequest(SECRET, BODY, NOW - DEFAULT_TOLERANCE_SECONDS);
    const result = await verifySignature({ secret: SECRET, timestamp, signature, rawBody: BODY, nowSeconds: NOW });
    expect(result).toEqual({ ok: true });
  });

  test("a timestamp from the future (clock skew beyond tolerance) is rejected", async () => {
    const { timestamp, signature } = await signRequest(SECRET, BODY, NOW + DEFAULT_TOLERANCE_SECONDS + 1);
    const result = await verifySignature({ secret: SECRET, timestamp, signature, rawBody: BODY, nowSeconds: NOW });
    expect(result.ok).toBe(false);
  });

  test("missing headers are rejected", async () => {
    const { timestamp, signature } = await signRequest(SECRET, BODY, NOW);
    expect(await verifySignature({ secret: SECRET, timestamp: null, signature, rawBody: BODY, nowSeconds: NOW })).toEqual({
      ok: false,
      reason: "missing signature headers",
    });
    expect(await verifySignature({ secret: SECRET, timestamp, signature: null, rawBody: BODY, nowSeconds: NOW })).toEqual({
      ok: false,
      reason: "missing signature headers",
    });
  });

  test("a non-numeric timestamp is rejected", async () => {
    const { signature } = await signRequest(SECRET, BODY, NOW);
    for (const bad of ["abc", "-1", "1.5", "1e9", " 123"]) {
      const result = await verifySignature({ secret: SECRET, timestamp: bad, signature, rawBody: BODY, nowSeconds: NOW });
      expect(result).toEqual({ ok: false, reason: "bad timestamp" });
    }
  });

  test("an uppercase hex signature is accepted (hex is case-insensitive)", async () => {
    const { timestamp, signature } = await signRequest(SECRET, BODY, NOW);
    const result = await verifySignature({
      secret: SECRET,
      timestamp,
      signature: signature.toUpperCase(),
      rawBody: BODY,
      nowSeconds: NOW,
    });
    expect(result).toEqual({ ok: true });
  });
});

describe("constantTimeEqual", () => {
  test("equal strings", () => expect(constantTimeEqual("abc123", "abc123")).toBe(true));
  test("different strings, same length", () => expect(constantTimeEqual("abc123", "abc124")).toBe(false));
  test("different lengths", () => expect(constantTimeEqual("abc", "abcd")).toBe(false));
  test("empty strings", () => expect(constantTimeEqual("", "")).toBe(true));
});
