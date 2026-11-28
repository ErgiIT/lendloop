/**
 * Overdue reminders: n8n -> Convex.
 *
 * n8n runs the daily schedule. It asks Convex for overdue loans
 * (GET /overdue-loans -> `overdueLoans`), sends each borrower a reminder, and
 * reports back (POST /reminder-status -> `recordReminder`). Both HTTP routes
 * live in convex/http.ts and check the HMAC signature first.
 *
 * These are internal functions: only the HTTP actions (after verifying the
 * signature) can call them, never a browser.
 */
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery } from "./_generated/server";
import { automationStatusValidator } from "./schema";
import { loanLengthInDays } from "./lib/loanRules";

/** One reminder per loan per day. Required format from the brief. */
export function reminderKey(loanId: Id<"loans">, date: string) {
  return `overdue:${loanId}:${date}`;
}

const MAX_OVERDUE_PER_RUN = 100;

/**
 * Approved loans whose end date is before `today`, minus the ones already
 * reminded successfully today (so re-running the workflow doesn't re-send).
 * Returns only what the reminder needs.
 */
export const overdueLoans = internalQuery({
  args: { today: v.string() },
  handler: async (ctx, { today }) => {
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_status_and_endDate", (q) => q.eq("status", "approved").lt("endDate", today))
      .take(MAX_OVERDUE_PER_RUN);

    const result = [];
    for (const loan of loans) {
      const already = await ctx.db
        .query("automationEvents")
        .withIndex("by_idempotencyKey", (q) => q.eq("idempotencyKey", reminderKey(loan._id, today)))
        .unique();
      if (already?.status === "sent") continue;

      const [tool, borrower, lender] = await Promise.all([
        ctx.db.get("tools", loan.toolId),
        ctx.db.get("users", loan.borrowerId),
        ctx.db.get("users", loan.lenderId),
      ]);
      if (!borrower) continue;

      result.push({
        loanId: loan._id,
        toolName: tool?.name ?? "a tool",
        endDate: loan.endDate,
        daysOverdue: loanLengthInDays(loan.endDate, today) - 1,
        borrower: { name: borrower.name, email: borrower.email },
        lenderName: lender?.name ?? "the lender",
      });
    }
    return result;
  },
});

/**
 * Idempotent write-back. The key is `overdue:{loanId}:{date}`:
 *   - no row yet           -> insert, "created"
 *   - row exists, "sent"   -> change nothing, "duplicate" (a retry or re-run)
 *   - row exists, "failed" and now "sent" -> upgrade it, "updated"
 * Never a second row for the same key. Mutations are serializable, so two
 * identical write-backs racing can't both insert: the second one sees the first.
 */
export const recordReminder = internalMutation({
  args: {
    loanId: v.string(), // untrusted string from the request; normalised below
    date: v.string(),
    status: automationStatusValidator,
    detail: v.optional(v.string()),
  },
  returns: v.union(
    v.literal("created"),
    v.literal("updated"),
    v.literal("duplicate"),
    v.literal("unknown_loan"),
  ),
  handler: async (ctx, args) => {
    const loanId = ctx.db.normalizeId("loans", args.loanId);
    if (!loanId || !(await ctx.db.get("loans", loanId))) return "unknown_loan";

    const idempotencyKey = reminderKey(loanId, args.date);
    const detail = args.detail?.slice(0, 500);
    const existing = await ctx.db
      .query("automationEvents")
      .withIndex("by_idempotencyKey", (q) => q.eq("idempotencyKey", idempotencyKey))
      .unique();

    if (!existing) {
      await ctx.db.insert("automationEvents", {
        loanId,
        type: "overdue_reminder",
        status: args.status,
        idempotencyKey,
        detail,
        createdAt: Date.now(),
      });
      return "created";
    }
    if (existing.status === "failed" && args.status === "sent") {
      await ctx.db.patch("automationEvents", existing._id, {
        status: "sent",
        detail,
        createdAt: Date.now(),
      });
      return "updated";
    }
    return "duplicate";
  },
});
