import { ConvexError } from "convex/values";
import type { Doc } from "@/convex/_generated/dataModel";
import { toDateString } from "@/convex/lib/loanRules";

// Small UI helpers shared by the pages. No business rules here: those live in
// convex/lib and run on the server.

export type Category = Doc<"tools">["category"];
export type Condition = Doc<"tools">["condition"];
export type LoanStatus = Doc<"loans">["status"];

export const CATEGORY_LABELS: Record<Category, string> = {
  power_tools: "Power tools",
  garden: "Garden",
  kitchen: "Kitchen",
  camping: "Camping",
  cleaning: "Cleaning",
  other: "Other",
};

export const CONDITION_LABELS: Record<Condition, string> = {
  like_new: "Like new",
  good: "Good",
  fair: "Fair",
  worn: "Worn",
};

export const CATEGORIES = Object.keys(CATEGORY_LABELS) as Category[];
export const CONDITIONS = Object.keys(CONDITION_LABELS) as Condition[];

/**
 * Today in UTC, as "YYYY-MM-DD": the "today" the server's rules use. Use it for
 * anything that mirrors a server rule (overdue, expired, still out), so the UI
 * never shows a button or badge the server disagrees with.
 */
export function utcToday(): string {
  return toDateString(Date.now());
}

/**
 * Today in the user's own timezone. Only for date-picker defaults, so a user
 * sees their own calendar day; never for a rule check (use `utcToday`).
 */
export function localToday(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Turn a thrown error into something we can show. ConvexError messages are
 * written for users ("You can't borrow your own tool."); anything else is
 * unexpected, so we don't show its internals.
 */
export function errorMessage(error: unknown): string {
  if (error instanceof ConvexError && typeof error.data === "string") return error.data;
  return "Something went wrong. Please try again.";
}
