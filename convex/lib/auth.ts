import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

// Every permission check in the backend goes through this file.
// The UI hides buttons for convenience; these are what actually enforce access.
//
// Two layers:
//  - small pure checks (isAdmin, isToolOwner, ...) that take plain objects and
//    return true/false. Easy to unit test.
//  - require* helpers that load data, call the pure checks, and throw.

type Ctx = QueryCtx | MutationCtx;

// ---------- pure checks ----------

export function isAdmin(user: Doc<"users">): boolean {
  return user.role === "admin";
}

export function isToolOwner(user: Doc<"users">, tool: Doc<"tools">): boolean {
  return tool.ownerId === user._id;
}

/** Owners can remove their own listing; admins can remove any listing. */
export function canRemoveTool(user: Doc<"users">, tool: Doc<"tools">): boolean {
  return isToolOwner(user, tool) || isAdmin(user);
}

export function isLender(user: Doc<"users">, loan: Doc<"loans">): boolean {
  return loan.lenderId === user._id;
}

export function isBorrower(user: Doc<"users">, loan: Doc<"loans">): boolean {
  return loan.borrowerId === user._id;
}

// ---------- require* helpers (load + check + throw) ----------

/** The signed-in user's row in `users`, or null if signed out / not stored yet. */
export async function getCurrentUser(ctx: Ctx): Promise<Doc<"users"> | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;
  return await ctx.db
    .query("users")
    .withIndex("by_tokenIdentifier", (q) =>
      q.eq("tokenIdentifier", identity.tokenIdentifier),
    )
    .unique();
}

/** Throws unless a signed-in, stored user is making the call. */
export async function requireUser(ctx: Ctx): Promise<Doc<"users">> {
  const user = await getCurrentUser(ctx);
  if (!user) throw new ConvexError("You must be signed in.");
  return user;
}

/** Throws unless the caller is an admin. Role comes from our DB, never from the client. */
export async function requireAdmin(ctx: Ctx): Promise<Doc<"users">> {
  const user = await requireUser(ctx);
  if (!isAdmin(user)) throw new ConvexError("Admins only.");
  return user;
}

/** Loads a tool that hasn't been removed, or throws. */
export async function getActiveTool(ctx: Ctx, toolId: Id<"tools">): Promise<Doc<"tools">> {
  const tool = await ctx.db.get("tools", toolId);
  if (!tool || tool.isRemoved) throw new ConvexError("Tool not found.");
  return tool;
}

/** Throws unless the caller owns this (non-removed) tool. */
export async function requireToolOwner(
  ctx: Ctx,
  toolId: Id<"tools">,
): Promise<{ user: Doc<"users">; tool: Doc<"tools"> }> {
  const user = await requireUser(ctx);
  const tool = await getActiveTool(ctx, toolId);
  if (!isToolOwner(user, tool)) {
    throw new ConvexError("You can only manage your own tools.");
  }
  return { user, tool };
}

async function getLoan(ctx: Ctx, loanId: Id<"loans">): Promise<Doc<"loans">> {
  const loan = await ctx.db.get("loans", loanId);
  if (!loan) throw new ConvexError("Loan not found.");
  return loan;
}

/** Throws unless the caller is the lender (tool owner) on this loan. */
export async function requireLender(
  ctx: Ctx,
  loanId: Id<"loans">,
): Promise<{ user: Doc<"users">; loan: Doc<"loans"> }> {
  const user = await requireUser(ctx);
  const loan = await getLoan(ctx, loanId);
  if (!isLender(user, loan)) {
    throw new ConvexError("Only the lender can do this.");
  }
  return { user, loan };
}

/** Throws unless the caller is the borrower on this loan. */
export async function requireBorrower(
  ctx: Ctx,
  loanId: Id<"loans">,
): Promise<{ user: Doc<"users">; loan: Doc<"loans"> }> {
  const user = await requireUser(ctx);
  const loan = await getLoan(ctx, loanId);
  if (!isBorrower(user, loan)) {
    throw new ConvexError("Only the borrower can do this.");
  }
  return { user, loan };
}
