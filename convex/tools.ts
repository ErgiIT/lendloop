import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { categoryValidator, conditionValidator } from "./schema";
import {
  canRemoveTool,
  getActiveTool,
  requireToolOwner,
  requireUser,
} from "./lib/auth";
import { findOverdueLoan } from "./lib/availability";
import { isValidDate } from "./lib/loanRules";
import { notifyLoanEvent } from "./notifications";

// Listing caps. Queries always return a bounded number of rows.
const PUBLIC_LIMIT = 100;
const LIST_LIMIT = 100;

/**
 * Public landing page. Anyone can call this, signed in or not, so it returns
 * ONLY name and category. The `returns` validator makes that a hard contract:
 * if someone later adds a field to the object below, Convex rejects the
 * response instead of leaking it.
 */
export const listPublic = query({
  args: {},
  returns: v.array(v.object({ name: v.string(), category: categoryValidator })),
  handler: async (ctx) => {
    const tools = await ctx.db
      .query("tools")
      .withIndex("by_isRemoved_and_category", (q) => q.eq("isRemoved", false))
      .order("desc")
      .take(PUBLIC_LIMIT);
    return tools.map((tool) => ({ name: tool.name, category: tool.category }));
  },
});

/**
 * Signed-in browse page: every active tool with owner and availability.
 * `today` comes from the client because queries must not read the clock
 * (Convex caches query results; a clock read would make them stale).
 */
export const list = query({
  args: { category: v.optional(categoryValidator), today: v.string() },
  handler: async (ctx, { category, today }) => {
    const user = await requireUser(ctx);
    if (!isValidDate(today)) throw new ConvexError("Invalid date.");

    const tools = await ctx.db
      .query("tools")
      .withIndex("by_isRemoved_and_category", (q) =>
        category === undefined
          ? q.eq("isRemoved", false)
          : q.eq("isRemoved", false).eq("category", category),
      )
      .order("desc")
      .take(LIST_LIMIT);

    return await Promise.all(
      tools.map(async (tool) => {
        const owner = await ctx.db.get("users", tool.ownerId);
        // Approved loans that haven't ended yet, soonest first.
        const bookings = await ctx.db
          .query("loans")
          .withIndex("by_toolId_and_status_and_endDate", (q) =>
            q.eq("toolId", tool._id).eq("status", "approved").gte("endDate", today),
          )
          .take(10);
        const current = bookings.find((loan) => loan.startDate <= today);
        // Past its end date and not returned yet: still out, not "Available".
        const overdue = await findOverdueLoan(ctx, tool._id, today);

        return {
          _id: tool._id,
          name: tool.name,
          category: tool.category,
          condition: tool.condition,
          description: tool.description,
          isMine: tool.ownerId === user._id,
          owner: {
            name: owner?.name ?? "Unknown",
            isTrustedLender: owner?.isTrustedLender ?? false,
          },
          overdueSince: overdue?.endDate ?? null,
          onLoanUntil: current?.endDate ?? null,
          upcoming: bookings
            .filter((loan) => loan.startDate > today)
            .map((loan) => ({ startDate: loan.startDate, endDate: loan.endDate })),
        };
      }),
    );
  },
});

/** The caller's own active listings. */
export const myListings = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    return await ctx.db
      .query("tools")
      .withIndex("by_ownerId_and_isRemoved", (q) =>
        q.eq("ownerId", user._id).eq("isRemoved", false),
      )
      .order("desc")
      .take(LIST_LIMIT);
  },
});

const toolFields = {
  name: v.string(),
  category: categoryValidator,
  condition: conditionValidator,
  description: v.string(),
};

/** Trim and length-check user text. Category/condition are already checked by the validators. */
function cleanToolInput(input: { name: string; description: string }) {
  const name = input.name.trim();
  const description = input.description.trim();
  if (name.length < 2 || name.length > 80) {
    throw new ConvexError("Name must be 2–80 characters.");
  }
  if (description.length > 500) {
    throw new ConvexError("Description must be at most 500 characters.");
  }
  return { name, description };
}

export const create = mutation({
  args: toolFields,
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const { name, description } = cleanToolInput(args);
    return await ctx.db.insert("tools", {
      ownerId: user._id, // owner is always the caller, never an argument
      name,
      description,
      category: args.category,
      condition: args.condition,
      isRemoved: false,
      createdAt: Date.now(),
    });
  },
});

export const update = mutation({
  args: { toolId: v.id("tools"), ...toolFields },
  handler: async (ctx, { toolId, ...args }) => {
    await requireToolOwner(ctx, toolId);
    const { name, description } = cleanToolInput(args);
    await ctx.db.patch("tools", toolId, {
      name,
      description,
      category: args.category,
      condition: args.condition,
    });
  },
});

/**
 * Soft-delete a listing. Allowed for the owner, or for an admin (moderation).
 * Open (pending) requests for it are cancelled. Approved loans are left alone:
 * the borrower may already have the tool and still needs to return it.
 */
export const remove = mutation({
  args: { toolId: v.id("tools") },
  handler: async (ctx, { toolId }) => {
    const user = await requireUser(ctx);
    const tool = await getActiveTool(ctx, toolId);
    if (!canRemoveTool(user, tool)) {
      throw new ConvexError("You can only remove your own tools.");
    }

    await ctx.db.patch("tools", toolId, { isRemoved: true });

    // Read first, then patch (we're changing the indexed `status` field).
    const pending = await ctx.db
      .query("loans")
      .withIndex("by_toolId_and_status_and_endDate", (q) =>
        q.eq("toolId", toolId).eq("status", "pending"),
      )
      .take(100);
    const now = Date.now();
    for (const loan of pending) {
      await ctx.db.patch("loans", loan._id, { status: "cancelled", updatedAt: now });
      // The borrower is told their request can't happen any more.
      await notifyLoanEvent(ctx, loan._id, "loan.cancelled", "borrower");
    }
  },
});
