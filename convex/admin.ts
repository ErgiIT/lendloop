import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { requireAdmin } from "./lib/auth";
import { withNames } from "./lib/loanView";

// Admin-only functions. Each one starts with requireAdmin, which reads the
// role from our own `users` table. A non-admin calling these from the browser
// console gets "Admins only."
//
// Removing a listing is NOT here: tools.remove already allows admins
// (canRemoveTool), so there is one removal path with one set of side effects.

const LIMIT = 200;

/** Every loan in the system, newest first. */
export const allLoans = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const loans = await ctx.db.query("loans").order("desc").take(LIMIT);
    return await Promise.all(loans.map((loan) => withNames(ctx, loan)));
  },
});

/** Every active listing with its owner's name. */
export const allTools = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const tools = await ctx.db
      .query("tools")
      .withIndex("by_isRemoved_and_category", (q) => q.eq("isRemoved", false))
      .order("desc")
      .take(LIMIT);
    return await Promise.all(
      tools.map(async (tool) => {
        const owner = await ctx.db.get("users", tool.ownerId);
        return { ...tool, ownerName: owner?.name ?? "Unknown" };
      }),
    );
  },
});

/** Users, for the Trusted Lender toggle. Admins may see emails; nobody else can. */
export const allUsers = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const users = await ctx.db.query("users").take(LIMIT);
    return users.map((user) => ({
      _id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      isTrustedLender: user.isTrustedLender,
    }));
  },
});

export const setTrustedLender = mutation({
  args: { userId: v.id("users"), isTrustedLender: v.boolean() },
  handler: async (ctx, { userId, isTrustedLender }) => {
    await requireAdmin(ctx);
    await ctx.db.patch("users", userId, { isTrustedLender });
  },
});
