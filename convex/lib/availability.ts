import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { rangesOverlap } from "./loanRules";

// Database lookups behind "is this tool free?". Used by the browse page
// (tools.list) and by the request / approve mutations, so the badge a user sees
// and the rule the server enforces can't drift apart.

/**
 * Approved loans on this tool that share at least one day with the range.
 * The index lets us skip every loan that ended before `startDate`; the rest
 * are checked with the pure `rangesOverlap` rule.
 */
export async function findApprovedOverlap(
  ctx: QueryCtx,
  toolId: Id<"tools">,
  range: { startDate: string; endDate: string },
): Promise<Doc<"loans"> | null> {
  const candidates = await ctx.db
    .query("loans")
    .withIndex("by_toolId_and_status_and_endDate", (q) =>
      q.eq("toolId", toolId).eq("status", "approved").gte("endDate", range.startDate),
    )
    .take(100);
  return candidates.find((loan) => rangesOverlap(loan, range)) ?? null;
}

/**
 * An approved loan on this tool whose end date has passed but that the lender
 * hasn't marked returned. The tool is still in the borrower's hands, so it
 * isn't available for anyone else, whatever dates they ask for.
 */
export async function findOverdueLoan(
  ctx: QueryCtx,
  toolId: Id<"tools">,
  today: string,
): Promise<Doc<"loans"> | null> {
  return await ctx.db
    .query("loans")
    .withIndex("by_toolId_and_status_and_endDate", (q) =>
      q.eq("toolId", toolId).eq("status", "approved").lt("endDate", today),
    )
    .first();
}
