/**
 * Public HTTP endpoints, called only by n8n:
 *   GET  /overdue-loans    -> overdue loans to remind today
 *   POST /reminder-status  -> n8n reports whether a reminder went out
 *
 * Base URL: https://<deployment>.convex.site
 *
 * Every request must be signed exactly like Convex signs its own webhooks
 * (convex/lib/hmac.ts): HMAC-SHA256(secret, `${timestamp}.${rawBody}`). For the
 * GET the body is empty, so n8n signs `${timestamp}.`. The signature is checked
 * BEFORE anything else: no parsing, no database reads for unsigned requests.
 */
import { httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import { env, httpAction } from "./_generated/server";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, verifySignature } from "./lib/hmac";
import { addDays, isValidDate, toDateString } from "./lib/loanRules";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Returns an error Response if the request isn't correctly signed, else null. */
async function rejectUnsigned(request: Request, rawBody: string): Promise<Response | null> {
  const secret = env.LENDLOOP_WEBHOOK_SECRET;
  if (!secret) {
    console.error("LENDLOOP_WEBHOOK_SECRET is not set");
    return json({ error: "not configured" }, 500);
  }
  const result = await verifySignature({
    secret,
    timestamp: request.headers.get(TIMESTAMP_HEADER),
    signature: request.headers.get(SIGNATURE_HEADER),
    rawBody,
    nowSeconds: Date.now() / 1000,
  });
  if (!result.ok) {
    // The reason goes to our logs only; the caller just learns "no".
    console.warn(`Rejected ${request.method} ${new URL(request.url).pathname}: ${result.reason}`);
    return json({ error: "invalid signature" }, 401);
  }
  return null;
}

const http = httpRouter();

http.route({
  path: "/overdue-loans",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const rejected = await rejectUnsigned(request, await request.text());
    if (rejected) return rejected;

    // "today" in UTC (see DECISIONS #4). n8n echoes it back in the write-back,
    // so both sides agree on the date in the idempotency key.
    const today = toDateString(Date.now());
    const { loans, hasMore } = await ctx.runQuery(internal.reminders.overdueLoans, { today });
    return json({ today, loans, hasMore });
  }),
});

http.route({
  path: "/reminder-status",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const rawBody = await request.text();
    const rejected = await rejectUnsigned(request, rawBody);
    if (rejected) return rejected;

    // Signed, but still validate the shape: a bug in the workflow shouldn't
    // write garbage. Treat the parsed JSON as unknown until checked.
    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return json({ error: "body must be JSON" }, 400);
    }
    const { loanId, date, status, detail } = (body ?? {}) as Record<string, unknown>;
    const today = toDateString(Date.now());
    if (typeof loanId !== "string") return json({ error: "loanId must be a string" }, 400);
    if (typeof date !== "string" || !isValidDate(date)) {
      return json({ error: "date must be YYYY-MM-DD" }, 400);
    }
    // Only today or yesterday (a run that started just before midnight UTC).
    if (date !== today && date !== addDays(today, -1)) {
      return json({ error: "date must be today or yesterday (UTC)" }, 400);
    }
    if (status !== "sent" && status !== "failed") {
      return json({ error: 'status must be "sent" or "failed"' }, 400);
    }
    if (detail !== undefined && typeof detail !== "string") {
      return json({ error: "detail must be a string" }, 400);
    }

    const result = await ctx.runMutation(internal.reminders.recordReminder, {
      loanId,
      date,
      status,
      detail,
    });
    if (result === "unknown_loan") return json({ error: "unknown loanId" }, 404);
    // 200 for "duplicate" too: a retry after a lost response must succeed.
    return json({ ok: true, result });
  }),
});

export default http;
