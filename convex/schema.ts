import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// Shared validators, so mutations and the schema agree on allowed values.
export const roleValidator = v.union(v.literal("user"), v.literal("admin"));

export const categoryValidator = v.union(
  v.literal("power_tools"),
  v.literal("garden"),
  v.literal("kitchen"),
  v.literal("camping"),
  v.literal("cleaning"),
  v.literal("other"),
);

export const conditionValidator = v.union(
  v.literal("like_new"),
  v.literal("good"),
  v.literal("fair"),
  v.literal("worn"),
);

export const loanStatusValidator = v.union(
  v.literal("pending"),
  v.literal("approved"),
  v.literal("declined"),
  v.literal("cancelled"),
  v.literal("returned"),
);

export const automationTypeValidator = v.union(
  v.literal("request_notification"),
  v.literal("overdue_reminder"),
);

export const automationStatusValidator = v.union(
  v.literal("sent"),
  v.literal("failed"),
);

export default defineSchema({
  users: defineTable({
    // Canonical identity from the verified JWT: "<issuer>|<subject>".
    // Unique even if we ever add a second auth provider.
    tokenIdentifier: v.string(),
    name: v.string(),
    email: v.string(),
    role: roleValidator,
    isTrustedLender: v.boolean(),
  })
    .index("by_tokenIdentifier", ["tokenIdentifier"])
    .index("by_email", ["email"]),

  tools: defineTable({
    ownerId: v.id("users"),
    name: v.string(),
    category: categoryValidator,
    condition: conditionValidator,
    description: v.string(),
    isRemoved: v.boolean(), // soft delete: keeps loan history intact
    createdAt: v.number(),
  })
    .index("by_ownerId_and_isRemoved", ["ownerId", "isRemoved"])
    // Main listing: all active tools, optionally narrowed to one category.
    .index("by_isRemoved_and_category", ["isRemoved", "category"]),

  // A loan starts life as a borrow request ("pending").
  loans: defineTable({
    toolId: v.id("tools"),
    lenderId: v.id("users"),
    borrowerId: v.id("users"),
    startDate: v.string(), // "YYYY-MM-DD" (date only, compares correctly as a string)
    endDate: v.string(), // "YYYY-MM-DD", inclusive
    status: loanStatusValidator,
    returnedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    // "Approved loans for this tool that end on/after date X": availability
    // and the overlap check read only the rows that can matter.
    .index("by_toolId_and_status_and_endDate", ["toolId", "status", "endDate"])
    .index("by_borrowerId", ["borrowerId"])
    .index("by_lenderId", ["lenderId"])
    // Overdue scan (phase 4): status = approved AND endDate < today.
    .index("by_status_and_endDate", ["status", "endDate"]),

  // Log of every automation call. Used for idempotent write-backs from n8n
  // and to show "Reminder sent 2 days ago" in the UI.
  automationEvents: defineTable({
    loanId: v.id("loans"),
    type: automationTypeValidator,
    status: automationStatusValidator,
    idempotencyKey: v.string(), // unique by logic: checked before every insert
    detail: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_idempotencyKey", ["idempotencyKey"])
    .index("by_loanId", ["loanId"]),
});
