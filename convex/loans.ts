import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import {
  getActiveTool,
  isToolOwner,
  requireBorrower,
  requireLender,
  requireUser,
} from "./lib/auth";
import { findApprovedOverlap, findOverdueLoan } from "./lib/availability";
import { withNames } from "./lib/loanView";
import { notifyLoanEvent } from "./notifications";
import {
  canTransition,
  isExpiredRequest,
  toDateString,
  validateLoanDates,
} from "./lib/loanRules";

const LIST_LIMIT = 50;

const STILL_OUT_MESSAGE =
  "This tool hasn't come back from its last loan yet. It can be booked again once the lender marks it returned.";

// ---------- helpers ----------

/** Move a loan to a new status, enforcing the state machine. */
async function setStatus(
  ctx: MutationCtx,
  loan: Doc<"loans">,
  to: Doc<"loans">["status"],
  extra: { returnedAt?: number } = {},
) {
  if (!canTransition(loan.status, to)) {
    throw new ConvexError(`This request is already ${loan.status}, so it can't be ${to}.`);
  }
  await ctx.db.patch("loans", loan._id, { status: to, updatedAt: Date.now(), ...extra });
}

// ---------- borrower actions ----------

/** Ask to borrow a tool for an inclusive date range. Creates a "pending" loan. */
export const request = mutation({
  args: { toolId: v.id("tools"), startDate: v.string(), endDate: v.string() },
  handler: async (ctx, { toolId, startDate, endDate }) => {
    const user = await requireUser(ctx);
    const tool = await getActiveTool(ctx, toolId);

    if (isToolOwner(user, tool)) {
      throw new ConvexError("You can't borrow your own tool.");
    }

    const today = toDateString(Date.now());
    const dateError = validateLoanDates(startDate, endDate, today);
    if (dateError) throw new ConvexError(dateError);

    // One open request per person per tool keeps the lender's inbox sane.
    // Bounded read, then check in JS. Pending requests per tool stay small
    // (at most one per borrower), so 100 is plenty.
    const pendingForTool = await ctx.db
      .query("loans")
      .withIndex("by_toolId_and_status_and_endDate", (q) =>
        q.eq("toolId", toolId).eq("status", "pending"),
      )
      .take(100);
    if (pendingForTool.some((loan) => loan.borrowerId === user._id)) {
      throw new ConvexError("You already have a pending request for this tool.");
    }

    // Early, friendly checks. The authoritative ones run again on approve.
    if (await findOverdueLoan(ctx, toolId, today)) {
      throw new ConvexError(STILL_OUT_MESSAGE);
    }
    if (await findApprovedOverlap(ctx, toolId, { startDate, endDate })) {
      throw new ConvexError("The tool is already booked for some of those dates.");
    }

    const now = Date.now();
    const loanId = await ctx.db.insert("loans", {
      toolId,
      lenderId: tool.ownerId,
      borrowerId: user._id,
      startDate,
      endDate,
      status: "pending",
      createdAt: now,
      updatedAt: now,
    });
    await notifyLoanEvent(ctx, loanId, "loan.requested", "lender");
    return loanId;
  },
});

/** Borrower withdraws their own pending request. */
export const cancel = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const { loan } = await requireBorrower(ctx, loanId);
    await setStatus(ctx, loan, "cancelled");
    await notifyLoanEvent(ctx, loanId, "loan.cancelled", "lender");
  },
});

// ---------- lender actions ----------

/**
 * Lender approves a request. Rejected if:
 *   - the start date has passed (the request sat pending too long),
 *   - the tool is still out on an overdue loan,
 *   - the dates overlap a loan that's already approved.
 * Convex mutations are serializable transactions, so two approvals racing for
 * the same dates can't both succeed: one sees the other.
 */
export const approve = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const { loan } = await requireLender(ctx, loanId);
    if (!canTransition(loan.status, "approved")) {
      throw new ConvexError(`This request is already ${loan.status}, so it can't be approved.`);
    }
    await getActiveTool(ctx, loan.toolId);

    const today = toDateString(Date.now());
    if (isExpiredRequest(loan, today)) {
      throw new ConvexError(
        "This request's start date has passed. Decline it; the borrower can ask again with new dates.",
      );
    }
    if (await findOverdueLoan(ctx, loan.toolId, today)) {
      throw new ConvexError(STILL_OUT_MESSAGE);
    }

    const clash = await findApprovedOverlap(ctx, loan.toolId, loan);
    if (clash) {
      throw new ConvexError(
        `Overlaps an approved loan (${clash.startDate} to ${clash.endDate}). Decline this one instead.`,
      );
    }
    await setStatus(ctx, loan, "approved");
    await notifyLoanEvent(ctx, loanId, "loan.approved", "borrower");
  },
});

export const decline = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const { loan } = await requireLender(ctx, loanId);
    await setStatus(ctx, loan, "declined");
    await notifyLoanEvent(ctx, loanId, "loan.declined", "borrower");
  },
});

/** Lender confirms the tool came back. Frees the dates for new bookings. */
export const markReturned = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const { loan } = await requireLender(ctx, loanId);
    await setStatus(ctx, loan, "returned", { returnedAt: Date.now() });
    await notifyLoanEvent(ctx, loanId, "loan.returned", "borrower");
  },
});

// ---------- lists ----------

/** Requests I've made (I'm the borrower), newest first. */
export const myRequests = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_borrowerId", (q) => q.eq("borrowerId", user._id))
      .order("desc")
      .take(LIST_LIMIT);
    return await Promise.all(loans.map((loan) => withNames(ctx, loan)));
  },
});

/** Requests for my tools (I'm the lender), newest first. */
export const incoming = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_lenderId", (q) => q.eq("lenderId", user._id))
      .order("desc")
      .take(LIST_LIMIT);
    return await Promise.all(loans.map((loan) => withNames(ctx, loan)));
  },
});
