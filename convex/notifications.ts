/**
 * Loan notifications: Convex -> n8n signed webhook.
 *
 * Flow:
 *   1. A loan mutation (request, approve, ...) calls `notifyLoanEvent`. That
 *      only *schedules* `send`; it is part of the mutation's transaction, so
 *      if the mutation fails nothing is scheduled, and if it commits the
 *      webhook is guaranteed to be attempted.
 *   2. `send` (an action, because only actions may call fetch) builds a
 *      minimal payload, signs it, POSTs it to n8n and retries transient
 *      failures through the scheduler.
 *   3. The final outcome is written to `automationEvents` (sent / failed).
 *
 * Delivery is at-least-once: if n8n received a request but the response was
 * lost, we retry and n8n sees it twice. `eventId` is stable across retries so
 * the receiver can drop duplicates.
 */
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  env,
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
} from "./_generated/server";
import { automationStatusValidator, automationTypeValidator } from "./schema";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, signRequest } from "./lib/hmac";

export const loanEventValidator = v.union(
  v.literal("loan.requested"),
  v.literal("loan.approved"),
  v.literal("loan.declined"),
  v.literal("loan.cancelled"),
  v.literal("loan.returned"),
);
export type LoanEvent = typeof loanEventValidator.type;

const recipientValidator = v.union(v.literal("lender"), v.literal("borrower"));
type Recipient = typeof recipientValidator.type;

const MAX_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [10_000, 60_000]; // before attempt 2, before attempt 3
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Call from a mutation after a loan changes. Each event happens at most once
 * per loan (the state machine guarantees it), so `loanId + event` is a
 * natural unique key.
 */
export async function notifyLoanEvent(
  ctx: MutationCtx,
  loanId: Id<"loans">,
  event: LoanEvent,
  recipient: Recipient,
) {
  await ctx.scheduler.runAfter(0, internal.notifications.send, {
    loanId,
    event,
    recipient,
    attempt: 1,
  });
}

/** The loan status each event moves the loan to ("new status" in the payload). */
const STATUS_AFTER: Record<LoanEvent, Doc<"loans">["status"]> = {
  "loan.requested": "pending",
  "loan.approved": "approved",
  "loan.declined": "declined",
  "loan.cancelled": "cancelled",
  "loan.returned": "returned",
};

function eventIdFor(loanId: Id<"loans">, event: LoanEvent) {
  return `notify:${loanId}:${event}`;
}

/**
 * The webhook body. Only what a notification needs: who to tell, which tool,
 * which dates. No user ids, no tool description, no other party's email.
 */
export const buildPayload = internalQuery({
  args: { loanId: v.id("loans"), event: loanEventValidator, recipient: recipientValidator },
  handler: async (ctx, { loanId, event, recipient }) => {
    const loan = await ctx.db.get("loans", loanId);
    if (!loan) return null;
    const [tool, lender, borrower] = await Promise.all([
      ctx.db.get("tools", loan.toolId),
      ctx.db.get("users", loan.lenderId),
      ctx.db.get("users", loan.borrowerId),
    ]);
    if (!tool || !lender || !borrower) return null;

    const to = recipient === "lender" ? lender : borrower;
    const other = recipient === "lender" ? borrower : lender;
    return {
      eventId: eventIdFor(loanId, event),
      event,
      loan: {
        id: loanId,
        toolName: tool.name,
        startDate: loan.startDate,
        endDate: loan.endDate,
        // From the event, not the live row: a retry minutes later must still
        // describe this event even if the loan has moved on since.
        status: STATUS_AFTER[event],
      },
      recipient: { role: recipient, name: to.name, email: to.email },
      otherParty: { name: other.name },
    };
  },
});

/** Upsert by idempotency key, so retries and re-runs never create duplicates. */
export const recordEvent = internalMutation({
  args: {
    loanId: v.id("loans"),
    type: automationTypeValidator,
    status: automationStatusValidator,
    idempotencyKey: v.string(),
    detail: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("automationEvents")
      .withIndex("by_idempotencyKey", (q) => q.eq("idempotencyKey", args.idempotencyKey))
      .unique();
    if (existing) {
      await ctx.db.patch("automationEvents", existing._id, {
        status: args.status,
        detail: args.detail,
        createdAt: Date.now(),
      });
      return existing._id;
    }
    return await ctx.db.insert("automationEvents", { ...args, createdAt: Date.now() });
  },
});

type Outcome =
  | { kind: "sent" }
  | { kind: "retryable"; detail: string } // network error, timeout, 429, 5xx
  | { kind: "permanent"; detail: string }; // other 4xx: retrying won't help

async function postSigned(url: string, secret: string, rawBody: string): Promise<Outcome> {
  const { timestamp, signature } = await signRequest(secret, rawBody, Date.now() / 1000);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [TIMESTAMP_HEADER]: timestamp,
        [SIGNATURE_HEADER]: signature,
      },
      body: rawBody, // send exactly the string we signed
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.ok) return { kind: "sent" };
    const detail = `HTTP ${res.status}`;
    return res.status === 429 || res.status >= 500
      ? { kind: "retryable", detail }
      : { kind: "permanent", detail };
  } catch (error) {
    return { kind: "retryable", detail: error instanceof Error ? error.message : "network error" };
  }
}

export const send = internalAction({
  args: {
    loanId: v.id("loans"),
    event: loanEventValidator,
    recipient: recipientValidator,
    attempt: v.number(),
  },
  handler: async (ctx, { loanId, event, recipient, attempt }) => {
    const record = (status: "sent" | "failed", detail: string) =>
      ctx.runMutation(internal.notifications.recordEvent, {
        loanId,
        type: "request_notification", // all notifications about a borrow request
        status,
        idempotencyKey: eventIdFor(loanId, event),
        detail: `${event} -> ${recipient}: ${detail}`,
      });

    const url = env.N8N_WEBHOOK_URL;
    const secret = env.LENDLOOP_WEBHOOK_SECRET;
    if (!url || !secret) {
      await record("failed", "N8N_WEBHOOK_URL or LENDLOOP_WEBHOOK_SECRET is not set");
      return;
    }

    const payload = await ctx.runQuery(internal.notifications.buildPayload, {
      loanId,
      event,
      recipient,
    });
    if (!payload) {
      await record("failed", "loan, tool or user not found");
      return;
    }

    const outcome = await postSigned(url, secret, JSON.stringify(payload));

    if (outcome.kind === "sent") {
      await record("sent", attempt === 1 ? "delivered" : `delivered on attempt ${attempt}`);
    } else if (outcome.kind === "retryable" && attempt < MAX_ATTEMPTS) {
      await ctx.scheduler.runAfter(RETRY_DELAYS_MS[attempt - 1], internal.notifications.send, {
        loanId,
        event,
        recipient,
        attempt: attempt + 1,
      });
    } else {
      await record("failed", `${outcome.detail} after ${attempt} attempt(s)`);
    }
  },
});
