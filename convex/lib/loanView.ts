import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

const MAX_ACTIVITY = 5;
// Newest rows read before sorting. A loan has at most 3 notification rows plus
// one reminder row per overdue day; a retry moves a row's createdAt by seconds
// or minutes, never past 50 newer rows.
const ACTIVITY_WINDOW = 50;

/** What each notification event looks like on the loan card. */
const NOTIFY_LABELS: Record<string, { sent: string; failed: string }> = {
  "loan.requested": { sent: "Lender notified", failed: "Lender notification failed" },
  "loan.approved": { sent: "Borrower notified of approval", failed: "Approval notice failed" },
  "loan.declined": { sent: "Borrower notified of decline", failed: "Decline notice failed" },
  "loan.cancelled": { sent: "Cancellation notice sent", failed: "Cancellation notice failed" },
  "loan.returned": { sent: "Return confirmation sent", failed: "Return confirmation failed" },
};

function activityLabel(event: Doc<"automationEvents">) {
  if (event.type === "overdue_reminder") {
    return event.status === "sent" ? "Overdue reminder sent" : "Overdue reminder failed";
  }
  // Notification keys look like notify:<loanId>:<event> (convex/notifications.ts).
  const name = event.idempotencyKey.split(":")[2] ?? "";
  return NOTIFY_LABELS[name]?.[event.status] ?? `Notification ${event.status}`;
}

/**
 * Latest automation events for a loan, newest first. Only a label, the status
 * and the time: `detail` is for operators (logs/dashboard), not for the UI.
 */
async function loanActivity(ctx: QueryCtx, loan: Doc<"loans">) {
  const events = await ctx.db
    .query("automationEvents")
    .withIndex("by_loanId", (q) => q.eq("loanId", loan._id))
    .order("desc") // newest rows first, so a long-overdue loan shows recent ones
    .take(ACTIVITY_WINDOW);
  // Then sort on createdAt, not insertion order: createdAt moves when a retry
  // upgrades a row, so a row inserted a little earlier can be the newest.
  // Sorting before the cut means that row isn't dropped.
  return events
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, MAX_ACTIVITY)
    .map((event) => ({
      id: event._id,
      label: activityLabel(event),
      status: event.status,
      at: event.createdAt,
    }));
}

/**
 * A loan plus the names the UI shows. Only names and the trusted badge:
 * no emails or roles, so the other party's contact details never leak.
 * Also the loan's recent automation activity ("Lender notified", ...).
 */
export async function withNames(ctx: QueryCtx, loan: Doc<"loans">) {
  const [tool, lender, borrower, activity] = await Promise.all([
    ctx.db.get("tools", loan.toolId),
    ctx.db.get("users", loan.lenderId),
    ctx.db.get("users", loan.borrowerId),
    loanActivity(ctx, loan),
  ]);
  return {
    ...loan,
    toolName: tool?.name ?? "Deleted tool",
    toolRemoved: tool?.isRemoved ?? true,
    lenderName: lender?.name ?? "Unknown",
    lenderIsTrusted: lender?.isTrustedLender ?? false,
    borrowerName: borrower?.name ?? "Unknown",
    activity,
  };
}
