import type { Doc } from "../_generated/dataModel";

// Pure business rules for loans. No database access here, so they are easy to
// unit test and easy to read on their own. Mutations call them and turn a
// returned error message into a ConvexError.

type LoanStatus = Doc<"loans">["status"];

/** Longest loan we accept, in days (inclusive of both ends). */
export const MAX_LOAN_DAYS = 30;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** True for a real calendar date in "YYYY-MM-DD" form (rejects 2026-02-30). */
export function isValidDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** "YYYY-MM-DD" for a timestamp, in UTC. */
export function toDateString(timestampMs: number): string {
  return new Date(timestampMs).toISOString().slice(0, 10);
}

/** Shift a "YYYY-MM-DD" date by a number of days. */
export function addDays(date: string, days: number): string {
  return toDateString(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS);
}

/** Number of days a loan covers, counting both the start and end day. */
export function loanLengthInDays(startDate: string, endDate: string): number {
  return (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / DAY_MS + 1;
}

/**
 * Checks a requested date range. Returns an error message, or null if valid.
 * `today` is passed in (not read from the clock) so the function stays pure.
 */
export function validateLoanDates(
  startDate: string,
  endDate: string,
  today: string,
): string | null {
  if (!isValidDate(startDate) || !isValidDate(endDate)) {
    return "Dates must be real dates in YYYY-MM-DD format.";
  }
  if (startDate > endDate) return "Start date must be on or before the end date.";
  // "today" is UTC. Allow one day of slack on the start so someone west of UTC
  // can still pick their own local "today" late in the evening.
  if (startDate < addDays(today, -1)) return "Start date can't be in the past.";
  // No slack on the end: a loan that ended before (UTC) today would be overdue
  // the moment it was approved.
  if (endDate < today) return "End date can't be in the past (dates follow UTC).";
  if (loanLengthInDays(startDate, endDate) > MAX_LOAN_DAYS) {
    return `Loans can be at most ${MAX_LOAN_DAYS} days.`;
  }
  return null;
}

/**
 * Do two inclusive date ranges share at least one day?
 * Strings compare correctly because the format is fixed-width YYYY-MM-DD.
 *   Mar 1–5 vs Mar 5–8 -> true (both want the 5th)
 *   Mar 1–5 vs Mar 6–8 -> false
 */
export function rangesOverlap(
  a: { startDate: string; endDate: string },
  b: { startDate: string; endDate: string },
): boolean {
  return a.startDate <= b.endDate && b.startDate <= a.endDate;
}

/**
 * The loan state machine. Anything not listed here is rejected.
 *   pending  -> approved | declined (lender), cancelled (borrower)
 *   approved -> returned (lender)
 *   declined, cancelled, returned are final.
 */
const ALLOWED_TRANSITIONS: Record<LoanStatus, LoanStatus[]> = {
  pending: ["approved", "declined", "cancelled"],
  approved: ["returned"],
  declined: [],
  cancelled: [],
  returned: [],
};

export function canTransition(from: LoanStatus, to: LoanStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/**
 * A pending request that `validateLoanDates` would no longer accept: its start
 * is before yesterday (same one-day slack) or its end is before today.
 * Approving it would create a loan that is overdue, or nearly so, the moment
 * it starts, so the server refuses and the UI labels it.
 */
export function isExpiredRequest(
  loan: { status: LoanStatus; startDate: string; endDate: string },
  today: string,
): boolean {
  return (
    loan.status === "pending" &&
    (loan.startDate < addDays(today, -1) || loan.endDate < today)
  );
}

/** An approved loan whose end date has passed and that hasn't been returned. */
export function isOverdue(loan: { status: LoanStatus; endDate: string }, today: string): boolean {
  return loan.status === "approved" && loan.endDate < today;
}
