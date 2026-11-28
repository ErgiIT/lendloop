import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import { roleValidator } from "./schema";
import { getCurrentUser } from "./lib/auth";

/**
 * Upsert the signed-in Clerk user into `users`. Called by the client right
 * after sign-in. Name and email come from the verified JWT, never from args,
 * and role / isTrustedLender are never touched here.
 */
export const storeUser = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("You must be signed in.");

    const name = identity.name ?? identity.nickname ?? "Anonymous";
    const email = identity.email ?? "";

    const existing = await ctx.db
      .query("users")
      .withIndex("by_tokenIdentifier", (q) =>
        q.eq("tokenIdentifier", identity.tokenIdentifier),
      )
      .unique();

    if (existing) {
      // Keep profile data in sync with Clerk, but only write when it changed.
      if (existing.name !== name || existing.email !== email) {
        await ctx.db.patch("users", existing._id, { name, email });
      }
      return existing._id;
    }

    return await ctx.db.insert("users", {
      tokenIdentifier: identity.tokenIdentifier,
      name,
      email,
      role: "user",
      isTrustedLender: false,
    });
  },
});

/** The caller's own profile (or null). Only returns fields the UI needs. */
export const me = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return null;
    return {
      _id: user._id,
      name: user.name,
      role: user.role,
      isTrustedLender: user.isTrustedLender,
    };
  },
});

/**
 * Promote/demote a user. Internal = not callable from the browser, only from
 * the Convex dashboard or CLI (which need the deploy key):
 *   npx convex run users:setRole '{"email":"you@example.com","role":"admin"}'
 * The email must match exactly as Clerk stored it (Clerk lowercases emails);
 * surrounding spaces from a copy-paste are ignored.
 */
export const setRole = internalMutation({
  args: { email: v.string(), role: roleValidator },
  handler: async (ctx, args) => {
    const { role } = args;
    const email = args.email.trim();
    // Emails aren't guaranteed unique (two Clerk accounts can share one, and
    // users without an email claim are stored with ""), so refuse to guess.
    if (email === "") throw new ConvexError("Email is required.");
    const matches = await ctx.db
      .query("users")
      .withIndex("by_email", (q) => q.eq("email", email))
      .take(2);
    if (matches.length === 0) throw new ConvexError(`No user with email ${email}. Sign in once first.`);
    if (matches.length > 1) {
      throw new ConvexError(`More than one user has email ${email}. Change the role from the dashboard instead.`);
    }
    const user = matches[0];
    await ctx.db.patch("users", user._id, { role });
    return `${user.name} is now ${role}`;
  },
});
