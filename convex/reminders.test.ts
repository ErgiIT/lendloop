/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { signRequest } from "./lib/hmac";
import { addDays, toDateString } from "./lib/loanRules";
import { MAX_OVERDUE_PER_RUN, reminderKey } from "./reminders";

// Overdue reminders: the n8n -> Convex half. Covers the idempotent write-back
// and the HMAC check on the two HTTP endpoints.

const modules = import.meta.glob("./**/*.ts");
const SECRET = "test-secret-not-a-real-one";

beforeEach(() => {
  vi.useFakeTimers();
  process.env.LENDLOOP_WEBHOOK_SECRET = SECRET; // `env` in Convex is process.env
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env.LENDLOOP_WEBHOOK_SECRET;
});

/** One approved loan that ended `daysAgo` days ago. */
async function setupOverdue(daysAgo = 2) {
  const t = convexTest(schema, modules);
  const today = toDateString(Date.now());
  const loanId = await t.run(async (ctx) => {
    const lender = await ctx.db.insert("users", {
      tokenIdentifier: "x|alice",
      name: "Alice",
      email: "alice@example.test",
      role: "user",
      isTrustedLender: false,
    });
    const borrower = await ctx.db.insert("users", {
      tokenIdentifier: "x|bob",
      name: "Bob",
      email: "bob@example.test",
      role: "user",
      isTrustedLender: false,
    });
    const toolId = await ctx.db.insert("tools", {
      ownerId: lender,
      name: "Ladder",
      category: "other",
      condition: "good",
      description: "",
      isRemoved: false,
      createdAt: 0,
    });
    return await ctx.db.insert("loans", {
      toolId,
      lenderId: lender,
      borrowerId: borrower,
      startDate: addDays(today, -daysAgo - 3),
      endDate: addDays(today, -daysAgo),
      status: "approved",
      createdAt: 0,
      updatedAt: 0,
    });
  });
  return { t, today, loanId };
}

async function signedHeaders(rawBody: string) {
  const { timestamp, signature } = await signRequest(SECRET, rawBody, Date.now() / 1000);
  return {
    "Content-Type": "application/json",
    "X-LendLoop-Timestamp": timestamp,
    "X-LendLoop-Signature": signature,
  };
}

describe("overdueLoans", () => {
  test("returns approved loans past their end date with only the fields a reminder needs", async () => {
    const { t, today, loanId } = await setupOverdue(2);
    const { loans, hasMore } = await t.query(internal.reminders.overdueLoans, { today });
    expect(hasMore).toBe(false);
    expect(loans).toEqual([
      {
        loanId,
        toolName: "Ladder",
        endDate: addDays(today, -2),
        daysOverdue: 2,
        borrower: { name: "Bob", email: "bob@example.test" },
        lenderName: "Alice",
      },
    ]);
  });

  test("a loan ending today is not overdue", async () => {
    const { t, today } = await setupOverdue(0);
    expect((await t.query(internal.reminders.overdueLoans, { today })).loans).toEqual([]);
  });

  test("skips loans already reminded successfully today, but retries failed ones", async () => {
    const { t, today, loanId } = await setupOverdue();
    await t.mutation(internal.reminders.recordReminder, { loanId, date: today, status: "failed" });
    expect((await t.query(internal.reminders.overdueLoans, { today })).loans).toHaveLength(1);

    await t.mutation(internal.reminders.recordReminder, { loanId, date: today, status: "sent" });
    expect((await t.query(internal.reminders.overdueLoans, { today })).loans).toHaveLength(0);
  });

  test("past the per-run cap: reminded loans are skipped before the cap, so a re-run gets the rest", async () => {
    const { t, today, loanId } = await setupOverdue();
    // MAX_OVERDUE_PER_RUN more overdue loans on the same tool, so there is one more than a run returns.
    await t.run(async (ctx) => {
      const { toolId, lenderId, borrowerId, startDate, endDate } = (await ctx.db.get("loans", loanId))!;
      const copy = { toolId, lenderId, borrowerId, startDate, endDate, status: "approved" as const, createdAt: 0, updatedAt: 0 };
      for (let i = 0; i < MAX_OVERDUE_PER_RUN; i++) await ctx.db.insert("loans", copy);
    });

    const firstRun = await t.query(internal.reminders.overdueLoans, { today });
    expect(firstRun.loans).toHaveLength(MAX_OVERDUE_PER_RUN);
    expect(firstRun.hasMore).toBe(true);

    for (const loan of firstRun.loans) {
      await t.mutation(internal.reminders.recordReminder, { loanId: loan.loanId, date: today, status: "sent" });
    }
    const secondRun = await t.query(internal.reminders.overdueLoans, { today });
    expect(secondRun.loans).toHaveLength(1);
    expect(secondRun.hasMore).toBe(false);
  });
});

describe("recordReminder (idempotent write-back)", () => {
  test("same key twice -> one row; failed can be upgraded to sent, never back", async () => {
    const { t, today, loanId } = await setupOverdue();
    const record = (status: "sent" | "failed") =>
      t.mutation(internal.reminders.recordReminder, { loanId, date: today, status });

    expect(await record("failed")).toBe("created");
    expect(await record("failed")).toBe("duplicate");
    expect(await record("sent")).toBe("updated");
    expect(await record("sent")).toBe("duplicate");
    expect(await record("failed")).toBe("duplicate"); // a late "failed" can't undo a "sent"

    const rows = await t.run((ctx) =>
      ctx.db
        .query("automationEvents")
        .withIndex("by_idempotencyKey", (q) => q.eq("idempotencyKey", reminderKey(loanId, today)))
        .collect(),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("sent");
  });

  test("a different day is a different reminder", async () => {
    const { t, today, loanId } = await setupOverdue();
    expect(await t.mutation(internal.reminders.recordReminder, { loanId, date: today, status: "sent" })).toBe("created");
    expect(
      await t.mutation(internal.reminders.recordReminder, { loanId, date: addDays(today, -1), status: "sent" }),
    ).toBe("created");
  });

  test("unknown or malformed loan ids are refused", async () => {
    const { t, today } = await setupOverdue();
    expect(await t.mutation(internal.reminders.recordReminder, { loanId: "nope", date: today, status: "sent" })).toBe(
      "unknown_loan",
    );
  });
});

describe("HTTP endpoints (HMAC)", () => {
  test("GET /overdue-loans: unsigned -> 401, signed -> 200 with the list", async () => {
    const { t, today, loanId } = await setupOverdue();

    const unsigned = await t.fetch("/overdue-loans", { method: "GET" });
    expect(unsigned.status).toBe(401);

    const signed = await t.fetch("/overdue-loans", { method: "GET", headers: await signedHeaders("") });
    expect(signed.status).toBe(200);
    const body = await signed.json();
    expect(body.today).toBe(today);
    expect(body.hasMore).toBe(false);
    expect(body.loans.map((l: { loanId: string }) => l.loanId)).toEqual([loanId]);
  });

  test("POST /reminder-status: tampered body -> 401 and nothing written", async () => {
    const { t, today, loanId } = await setupOverdue();
    const rawBody = JSON.stringify({ loanId, date: today, status: "failed" });
    const headers = await signedHeaders(rawBody);

    const res = await t.fetch("/reminder-status", {
      method: "POST",
      headers,
      body: rawBody.replace("failed", "sent"),
    });
    expect(res.status).toBe(401);
    const rows = await t.run((ctx) => ctx.db.query("automationEvents").collect());
    expect(rows).toHaveLength(0);
  });

  test("POST /reminder-status: a signed retry is accepted as a duplicate", async () => {
    const { t, today, loanId } = await setupOverdue();
    const rawBody = JSON.stringify({ loanId, date: today, status: "sent" });
    const post = async () =>
      t.fetch("/reminder-status", { method: "POST", headers: await signedHeaders(rawBody), body: rawBody });

    const first = await post();
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true, result: "created" });

    const retry = await post();
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ ok: true, result: "duplicate" });
  });

  test("POST /reminder-status: signed but invalid input -> 400 / 404", async () => {
    const { t, today, loanId } = await setupOverdue();
    const post = async (rawBody: string) =>
      t.fetch("/reminder-status", { method: "POST", headers: await signedHeaders(rawBody), body: rawBody });

    expect((await post("not json")).status).toBe(400);
    expect((await post(JSON.stringify({ loanId, date: today, status: "maybe" }))).status).toBe(400);
    expect((await post(JSON.stringify({ loanId, date: addDays(today, -5), status: "sent" }))).status).toBe(400);
    expect((await post(JSON.stringify({ loanId: "nope", date: today, status: "sent" }))).status).toBe(404);
  });

  test("without a configured secret every request fails closed", async () => {
    const { t } = await setupOverdue();
    delete process.env.LENDLOOP_WEBHOOK_SECRET;
    const res = await t.fetch("/overdue-loans", { method: "GET", headers: await signedHeaders("") });
    expect(res.status).toBe(500);
  });
});
