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
import type { Id } from "./_generated/dataModel";
import {
  type ActionCtx,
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

function eventIdFor(loanId: Id<"loans">, event: LoanEvent) {
  return `notify:${loanId}:${event}`;
}

/**
 * The webhook body: exactly the fields the n8n message uses, nothing else.
 *   eventId    dedupe key (stable across retries)
 *   event      which message to send (it also implies the new status)
 *   loan       tool name and dates, for the message text
 *   recipient  who to send it to (name + email)
 *   otherParty the other person's NAME only, never their email
 * No user ids, no loan id beyond the one inside eventId, no tool description.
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
      loan: { toolName: tool.name, startDate: loan.startDate, endDate: loan.endDate },
      recipient: { name: to.name, email: to.email },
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
  handler: async (ctx, args) => {
    try {
      await sendOnce(ctx, args);
    } catch (error) {
      // An unexpected crash (a bug, a failed internal call) would otherwise
      // leave no row at all. Record it so it shows on the card and in the log.
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[notify] ${args.event} for ${args.loanId} crashed: ${message}`);
      await ctx.runMutation(internal.notifications.recordEvent, {
        loanId: args.loanId,
        type: "request_notification",
        status: "failed",
        idempotencyKey: eventIdFor(args.loanId, args.event),
        detail: `${args.event} -> ${args.recipient}: crashed: ${message}`,
      });
    }
  },
});

async function sendOnce(
  ctx: ActionCtx,
  { loanId, event, recipient, attempt }: {
    loanId: Id<"loans">;
    event: LoanEvent;
    recipient: Recipient;
    attempt: number;
  },
) {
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
  if (!payload.recipient.email) {
    // Clerk accounts without an email (e.g. phone-only) are stored with "".
    await record("failed", "recipient has no email address");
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
}
