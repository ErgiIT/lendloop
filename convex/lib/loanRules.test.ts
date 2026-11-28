import { describe, expect, test } from "vitest";
import {
  MAX_LOAN_DAYS,
  addDays,
  canTransition,
  isExpiredRequest,
  isOverdue,
  isValidDate,
  loanLengthInDays,
  rangesOverlap,
  validateLoanDates,
} from "./loanRules";

const r = (startDate: string, endDate: string) => ({ startDate, endDate });

describe("rangesOverlap (inclusive dates)", () => {
  test.each([
    // [a, b, overlaps?, why]
    [r("2026-03-01", "2026-03-05"), r("2026-03-05", "2026-03-08"), true, "share the end/start day"],
    [r("2026-03-01", "2026-03-05"), r("2026-03-06", "2026-03-08"), false, "back to back, no shared day"],
    [r("2026-03-01", "2026-03-10"), r("2026-03-03", "2026-03-04"), true, "b inside a"],
    [r("2026-03-03", "2026-03-04"), r("2026-03-01", "2026-03-10"), true, "a inside b"],
    [r("2026-03-01", "2026-03-05"), r("2026-03-01", "2026-03-05"), true, "identical"],
    [r("2026-03-05", "2026-03-05"), r("2026-03-05", "2026-03-05"), true, "same single day"],
    [r("2026-03-06", "2026-03-08"), r("2026-03-01", "2026-03-05"), false, "b before a"],
    [r("2026-12-30", "2027-01-02"), r("2027-01-01", "2027-01-05"), true, "across a year boundary"],
  ])("%o vs %o -> %s (%s)", (a, b, expected) => {
    expect(rangesOverlap(a, b)).toBe(expected);
    expect(rangesOverlap(b, a)).toBe(expected); // symmetric
  });
});

describe("isValidDate", () => {
  test("accepts real dates", () => {
    expect(isValidDate("2026-02-28")).toBe(true);
    expect(isValidDate("2028-02-29")).toBe(true); // leap year
  });
  test("rejects impossible or malformed dates", () => {
    for (const bad of ["2026-02-29", "2026-02-30", "2026-13-01", "2026-1-1", "26-01-01", "", "2026-01-01T00:00"]) {
      expect(isValidDate(bad)).toBe(false);
    }
  });
});

describe("validateLoanDates", () => {
  const today = "2026-11-28";
  test("a normal future range is fine", () => {
    expect(validateLoanDates("2026-12-01", "2026-12-03", today)).toBeNull();
  });
  test("start after end", () => {
    expect(validateLoanDates("2026-12-03", "2026-12-01", today)).toMatch(/on or before/);
  });
  test("one day of slack for time zones west of UTC", () => {
    expect(validateLoanDates("2026-11-27", "2026-11-29", today)).toBeNull();
    expect(validateLoanDates("2026-11-26", "2026-11-29", today)).toMatch(/past/);
  });
  test(`max ${MAX_LOAN_DAYS} days, both ends counted`, () => {
    const start = "2026-12-01";
    expect(validateLoanDates(start, addDays(start, MAX_LOAN_DAYS - 1), today)).toBeNull();
    expect(validateLoanDates(start, addDays(start, MAX_LOAN_DAYS), today)).toMatch(/at most/);
  });
  test("the end date has no slack: a loan can't end before today", () => {
    // A request covering only yesterday would be overdue the moment it's approved.
    expect(validateLoanDates("2026-11-27", "2026-11-27", today)).toMatch(/End date/);
    expect(validateLoanDates("2026-11-27", today, today)).toBeNull();
  });
  test("garbage dates", () => {
    expect(validateLoanDates("tomorrow", "2026-12-01", today)).toMatch(/real dates/);
  });
});

describe("loanLengthInDays / addDays", () => {
  test("inclusive length", () => {
    expect(loanLengthInDays("2026-12-01", "2026-12-01")).toBe(1);
    expect(loanLengthInDays("2026-12-01", "2026-12-03")).toBe(3);
  });
  test("addDays crosses month/year boundaries", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe("canTransition (the loan state machine)", () => {
  test("allowed moves", () => {
    expect(canTransition("pending", "approved")).toBe(true);
    expect(canTransition("pending", "declined")).toBe(true);
    expect(canTransition("pending", "cancelled")).toBe(true);
    expect(canTransition("approved", "returned")).toBe(true);
  });
  test("everything else is rejected", () => {
    expect(canTransition("pending", "returned")).toBe(false); // can't return what was never lent
    expect(canTransition("approved", "cancelled")).toBe(false); // borrower can't cancel once approved
    expect(canTransition("approved", "declined")).toBe(false);
    expect(canTransition("declined", "approved")).toBe(false); // final states are final
    expect(canTransition("returned", "approved")).toBe(false);
    expect(canTransition("cancelled", "pending")).toBe(false);
  });
});

describe("isOverdue", () => {
  const today = "2026-11-28";
  test("approved and ended before today", () => {
    expect(isOverdue({ status: "approved", endDate: "2026-11-27" }, today)).toBe(true);
  });
  test("the end date itself is not overdue yet", () => {
    expect(isOverdue({ status: "approved", endDate: today }, today)).toBe(false);
  });
  test("only approved loans can be overdue", () => {
    expect(isOverdue({ status: "returned", endDate: "2026-11-01" }, today)).toBe(false);
    expect(isOverdue({ status: "pending", endDate: "2026-11-01" }, today)).toBe(false);
  });
});

describe("isExpiredRequest", () => {
  const today = "2026-11-28";
  test("pending with a start date before yesterday", () => {
    expect(isExpiredRequest({ status: "pending", startDate: "2026-11-26", endDate: "2026-11-30" }, today)).toBe(true);
  });
  test("yesterday still counts as current (same one-day slack as new requests)", () => {
    expect(isExpiredRequest({ status: "pending", startDate: "2026-11-27", endDate: "2026-11-30" }, today)).toBe(false);
  });
  test("a request that ended before today has expired, even inside the start slack", () => {
    expect(isExpiredRequest({ status: "pending", startDate: "2026-11-27", endDate: "2026-11-27" }, today)).toBe(true);
    expect(isExpiredRequest({ status: "pending", startDate: "2026-11-27", endDate: today }, today)).toBe(false);
  });
  test("only pending requests expire", () => {
    expect(isExpiredRequest({ status: "approved", startDate: "2026-11-01", endDate: "2026-11-02" }, today)).toBe(false);
  });
});
