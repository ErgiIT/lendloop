/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { addDays, toDateString } from "./lib/loanRules";

// Integration tests: real Convex functions, an in-memory database, and
// fake signed-in users. They check the rules the UI can't enforce on its own:
// what happens when someone calls a mutation directly from the browser console.

const modules = import.meta.glob("./**/*.ts");

// Loan mutations schedule a webhook to n8n. Fake timers keep those scheduled
// actions from running (and trying to fetch) during the tests.
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const ISSUER = "https://test.local";

async function setup() {
  const t = convexTest(schema, modules);
  const as = (subject: string, name: string) =>
    t.withIdentity({ subject, issuer: ISSUER, name, email: `${subject}@example.test` });

  const alice = as("alice", "Alice"); // tool owner / lender
  const bob = as("bob", "Bob"); // borrower
  const eve = as("eve", "Eve"); // unrelated user
  for (const u of [alice, bob, eve]) await u.mutation(api.users.storeUser, {});

  const toolId = await alice.mutation(api.tools.create, {
    name: "Cordless drill",
    category: "power_tools",
    condition: "good",
    description: "18V",
  });

  const today = toDateString(Date.now());
  const days = (n: number) => addDays(today, n);
  return { t, alice, bob, eve, toolId, days };
}

describe("signing in", () => {
  test("new users are always plain users, whatever the client sends", async () => {
    const t = convexTest(schema, modules);
    // Extra claims in the identity (or args) can't make you an admin: storeUser
    // takes no args and hard-codes role "user".
    const mallory = t.withIdentity({ subject: "mallory", issuer: ISSUER, name: "M", role: "admin" } as never);
    await mallory.mutation(api.users.storeUser, {});
    const me = await mallory.query(api.users.me, {});
    expect(me?.role).toBe("user");
  });

  test("admin functions reject non-admins and signed-out callers", async () => {
    const { t, bob } = await setup();
    await expect(bob.query(api.admin.allLoans, {})).rejects.toThrow("Admins only.");
    await expect(bob.query(api.admin.allUsers, {})).rejects.toThrow("Admins only.");
    await expect(t.query(api.admin.allLoans, {})).rejects.toThrow("You must be signed in.");
  });

  test("the only functions that change role or trust are internal or admin-gated", async () => {
    // convex-test doesn't enforce the public/internal boundary (the real
    // server does: "Could not find public function"), so check how each
    // function is registered instead. If someone turns setRole into a public
    // `mutation`, this fails.
    const users = await import("./users");
    const testing = await import("./testing");
    const reminders = await import("./reminders");
    const internalOnly = [users.setRole, testing.backdateLoan, reminders.recordReminder, reminders.overdueLoans];
    for (const fn of internalOnly) {
      expect((fn as unknown as { isInternal?: boolean }).isInternal).toBe(true);
      expect((fn as unknown as { isPublic?: boolean }).isPublic).toBeUndefined();
    }
  });

  test("setRole (CLI only) needs one exact email match", async () => {
    const { t, bob } = await setup();
    const setRole = (email: string) => t.mutation(internal.users.setRole, { email, role: "admin" });

    await expect(setRole("   ")).rejects.toThrow("Email is required.");
    await expect(setRole("nobody@example.test")).rejects.toThrow("No user with email");

    // Two accounts sharing an email: refuse to guess which one.
    await t.run(async (ctx) => {
      await ctx.db.insert("users", {
        tokenIdentifier: "x|bob2",
        name: "Bob again",
        email: "bob@example.test",
        role: "user",
        isTrustedLender: false,
      });
    });
    await expect(setRole("bob@example.test")).rejects.toThrow("More than one user");

    // Spaces around a pasted email are ignored.
    await expect(setRole("  alice@example.test ")).resolves.toBe("Alice is now admin");
    expect((await bob.query(api.users.me, {}))?.role).toBe("user");
  });

  test("setTrustedLender is admin-only", async () => {
    const { bob, eve } = await setup();
    const me = await bob.query(api.users.me, {});
    await expect(
      eve.mutation(api.admin.setTrustedLender, { userId: me!._id, isTrustedLender: true }),
    ).rejects.toThrow("Admins only.");
  });
});

describe("tools", () => {
  test("the public listing returns only name and category", async () => {
    const { t } = await setup();
    const list = await t.query(api.tools.listPublic, {});
    expect(list).toEqual([{ name: "Cordless drill", category: "power_tools" }]);
  });

  test("only the owner can edit; owner or admin can remove", async () => {
    const { t, eve, toolId } = await setup();
    const edit = { toolId, name: "Mine now", category: "garden" as const, condition: "worn" as const, description: "" };
    await expect(eve.mutation(api.tools.update, edit)).rejects.toThrow("You can only manage your own tools.");
    await expect(eve.mutation(api.tools.remove, { toolId })).rejects.toThrow("You can only remove your own tools.");

    // Make Eve an admin the only way possible: an internal function.
    await t.run(async (ctx) => {
      const user = await ctx.db
        .query("users")
        .withIndex("by_email", (q) => q.eq("email", "eve@example.test"))
        .unique();
      await ctx.db.patch("users", user!._id, { role: "admin" });
    });
    await eve.mutation(api.tools.remove, { toolId }); // moderation works
    await expect(eve.mutation(api.tools.update, edit)).rejects.toThrow(); // still can't edit
  });
});

describe("loan permissions", () => {
  test("you can't borrow your own tool", async () => {
    const { alice, toolId, days } = await setup();
    await expect(
      alice.mutation(api.loans.request, { toolId, startDate: days(1), endDate: days(2) }),
    ).rejects.toThrow("You can't borrow your own tool.");
  });

  test("only the lender can approve, decline or mark returned", async () => {
    const { alice, bob, eve, toolId, days } = await setup();
    const loanId = await bob.mutation(api.loans.request, { toolId, startDate: days(1), endDate: days(2) });

    for (const fn of [api.loans.approve, api.loans.decline, api.loans.markReturned]) {
      await expect(bob.mutation(fn, { loanId })).rejects.toThrow("Only the lender can do this.");
      await expect(eve.mutation(fn, { loanId })).rejects.toThrow("Only the lender can do this.");
    }

    await alice.mutation(api.loans.approve, { loanId });
    await expect(eve.mutation(api.loans.markReturned, { loanId })).rejects.toThrow("Only the lender");
    await alice.mutation(api.loans.markReturned, { loanId });
  });

  test("only the borrower can cancel", async () => {
    const { alice, bob, toolId, days } = await setup();
    const loanId = await bob.mutation(api.loans.request, { toolId, startDate: days(1), endDate: days(2) });
    await expect(alice.mutation(api.loans.cancel, { loanId })).rejects.toThrow("Only the borrower can do this.");
    await bob.mutation(api.loans.cancel, { loanId });
  });

  test("the state machine blocks illegal moves", async () => {
    const { alice, bob, toolId, days } = await setup();
    const loanId = await bob.mutation(api.loans.request, { toolId, startDate: days(1), endDate: days(2) });
    await expect(alice.mutation(api.loans.markReturned, { loanId })).rejects.toThrow("already pending");
    await alice.mutation(api.loans.decline, { loanId });
    await expect(alice.mutation(api.loans.approve, { loanId })).rejects.toThrow("already declined");
  });
});

describe("overlap check", () => {
  test("a request that overlaps an approved loan is refused up front", async () => {
    const { alice, bob, eve, toolId, days } = await setup();
    const first = await bob.mutation(api.loans.request, { toolId, startDate: days(1), endDate: days(5) });
    await alice.mutation(api.loans.approve, { loanId: first });

    await expect(
      eve.mutation(api.loans.request, { toolId, startDate: days(5), endDate: days(7) }), // shares day 5
    ).rejects.toThrow("already booked");
    // Back-to-back is fine.
    await eve.mutation(api.loans.request, { toolId, startDate: days(6), endDate: days(7) });
  });

  test("two pending requests for the same dates: the second approval is refused", async () => {
    const { alice, bob, eve, toolId, days } = await setup();
    const a = await bob.mutation(api.loans.request, { toolId, startDate: days(1), endDate: days(3) });
    const b = await eve.mutation(api.loans.request, { toolId, startDate: days(2), endDate: days(4) });

    await alice.mutation(api.loans.approve, { loanId: a });
    await expect(alice.mutation(api.loans.approve, { loanId: b })).rejects.toThrow("Overlaps an approved loan");
  });

  test("returning a tool frees its dates", async () => {
    const { alice, bob, eve, toolId, days } = await setup();
    const a = await bob.mutation(api.loans.request, { toolId, startDate: days(1), endDate: days(3) });
    await alice.mutation(api.loans.approve, { loanId: a });
    await alice.mutation(api.loans.markReturned, { loanId: a });
    await eve.mutation(api.loans.request, { toolId, startDate: days(1), endDate: days(3) });
  });

  test("one pending request per borrower per tool", async () => {
    const { bob, toolId, days } = await setup();
    await bob.mutation(api.loans.request, { toolId, startDate: days(1), endDate: days(2) });
    await expect(
      bob.mutation(api.loans.request, { toolId, startDate: days(10), endDate: days(11) }),
    ).rejects.toThrow("already have a pending request");
  });
});

describe("time passing", () => {
  // Loans can only be created with future dates, so these tests create one
  // normally and then move its dates into the past, as days going by would.
  test("an overdue, unreturned tool shows as still out and can't be booked again", async () => {
    const { t, alice, bob, eve, toolId, days } = await setup();
    const first = await bob.mutation(api.loans.request, { toolId, startDate: days(1), endDate: days(3) });
    await alice.mutation(api.loans.approve, { loanId: first });
    await t.run((ctx) => ctx.db.patch("loans", first, { startDate: days(-8), endDate: days(-3) }));

    const [row] = await eve.query(api.tools.list, { today: days(0) });
    expect(row.overdueSince).toBe(days(-3));
    expect(row.onLoanUntil).toBeNull();

    // New request: refused even for dates that don't overlap the old loan.
    await expect(
      eve.mutation(api.loans.request, { toolId, startDate: days(1), endDate: days(2) }),
    ).rejects.toThrow("hasn't come back");

    // Approving a request that was made before the tool went overdue is refused too.
    await t.run((ctx) => ctx.db.patch("loans", first, { endDate: days(5) }));
    const second = await eve.mutation(api.loans.request, { toolId, startDate: days(6), endDate: days(7) });
    await t.run((ctx) => ctx.db.patch("loans", first, { endDate: days(-3) }));
    await expect(alice.mutation(api.loans.approve, { loanId: second })).rejects.toThrow("hasn't come back");

    // Once it's marked returned, it's free again.
    await alice.mutation(api.loans.markReturned, { loanId: first });
    await alice.mutation(api.loans.approve, { loanId: second });
  });

  test("a pending request whose dates have passed can't be approved, only declined", async () => {
    const { t, alice, bob, toolId, days } = await setup();
    const loanId = await bob.mutation(api.loans.request, { toolId, startDate: days(1), endDate: days(3) });
    await t.run((ctx) => ctx.db.patch("loans", loanId, { startDate: days(-27), endDate: days(-25) }));

    await expect(alice.mutation(api.loans.approve, { loanId })).rejects.toThrow("dates have passed");
    await alice.mutation(api.loans.decline, { loanId });
  });

  test("a long-overdue loan's card shows its newest activity", async () => {
    const { t, alice, bob, toolId, days } = await setup();
    const loanId = await bob.mutation(api.loans.request, { toolId, startDate: days(1), endDate: days(2) });
    await alice.mutation(api.loans.approve, { loanId });
    // 60 days of reminders, inserted oldest first, as the daily runs would.
    const DAY = 24 * 60 * 60 * 1000;
    const now = Date.now();
    await t.run(async (ctx) => {
      for (let i = 60; i >= 1; i--) {
        await ctx.db.insert("automationEvents", {
          loanId,
          type: "overdue_reminder",
          status: "sent",
          idempotencyKey: `overdue:${loanId}:${days(-i)}`,
          createdAt: now - i * DAY,
        });
      }
    });
    const [loan] = await bob.query(api.loans.myRequests, {});
    expect(loan.activity).toHaveLength(5);
    const newest = loan.activity.map((a) => a.at);
    expect(newest[0]).toBe(now - DAY); // yesterday's reminder first
    expect(newest).toEqual([...newest].sort((a, b) => b - a));
  });

  test("a request covering only yesterday can't be made or approved (it would be overdue at once)", async () => {
    const { t, alice, bob, toolId, days } = await setup();
    await expect(
      bob.mutation(api.loans.request, { toolId, startDate: days(-1), endDate: days(-1) }),
    ).rejects.toThrow("End date can't be in the past");

    // Made earlier, then the days went by: start is inside the one-day slack, end is not.
    const loanId = await bob.mutation(api.loans.request, { toolId, startDate: days(1), endDate: days(1) });
    await t.run((ctx) => ctx.db.patch("loans", loanId, { startDate: days(-1), endDate: days(-1) }));
    await expect(alice.mutation(api.loans.approve, { loanId })).rejects.toThrow("dates have passed");
  });
});
