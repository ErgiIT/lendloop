/**
 * Demo helpers. INTERNAL ONLY: no browser can call these; you run them with
 * `npx convex run`, which needs deploy access to the deployment.
 *
 * `backdateLoan` moves a loan's dates into the past so the overdue-reminder
 * workflow has something to find without waiting days:
 *
 *   npx convex run testing:backdateLoan '{"loanId":"<id>","startDate":"2026-11-18","endDate":"2026-11-22"}'
 *
 * It skips the normal date rules (no past start dates) on purpose; that is
 * the whole point. In production this file would not be deployed.
 */
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { isValidDate } from "./lib/loanRules";

export const backdateLoan = internalMutation({
  args: { loanId: v.id("loans"), startDate: v.string(), endDate: v.string() },
  handler: async (ctx, { loanId, startDate, endDate }) => {
    if (!isValidDate(startDate) || !isValidDate(endDate) || endDate < startDate) {
      throw new Error("Dates must be YYYY-MM-DD and end on or after start.");
    }
    const loan = await ctx.db.get("loans", loanId);
    if (!loan) throw new Error("Loan not found.");
    await ctx.db.patch("loans", loanId, { startDate, endDate });
    return { loanId, status: loan.status, startDate, endDate };
  },
});
