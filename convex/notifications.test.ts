/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { verifySignature } from "./lib/hmac";

// Loan notifications: the Convex -> n8n half. `fetch` is stubbed, so these
// check what Convex sends, how it retries, and what it records.

const modules = import.meta.glob("./**/*.ts");
const SECRET = "test-secret-not-a-real-one";
const URL = "https://n8n.test/webhook/lendloop-loan-event";

beforeEach(() => {
  vi.useFakeTimers();
  process.env.N8N_WEBHOOK_URL = URL; // `env` in Convex is process.env
  process.env.LENDLOOP_WEBHOOK_SECRET = SECRET;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.N8N_WEBHOOK_URL;
  delete process.env.LENDLOOP_WEBHOOK_SECRET;
});

/** A pending loan from Bob for Alice's ladder. */
async function setup({ lenderEmail = "alice@example.test" } = {}) {
  const t = convexTest(schema, modules);
  const loanId = await t.run(async (ctx) => {
    const user = (name: string, email: string) =>
      ctx.db.insert("users", {
        tokenIdentifier: `x|${name}`,
        name,
        email,
        role: "user",
        isTrustedLender: false,
      });
    const lender = await user("Alice", lenderEmail);
    const borrower = await user("Bob", "bob@example.test");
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
      startDate: "2026-12-01",
      endDate: "2026-12-03",
      status: "pending",
      createdAt: 0,
      updatedAt: 0,
    });
  });
  const send = () =>
    t.action(internal.notifications.send, {
      loanId,
      event: "loan.requested",
      recipient: "lender",
      attempt: 1,
    });
  const events = () =>
    t.run((ctx) =>
      ctx.db
        .query("automationEvents")
        .withIndex("by_loanId", (q) => q.eq("loanId", loanId))
        .collect(),
    );
  return { t, loanId, send, events };
}

/** Stub `fetch` to answer with these HTTP statuses, one per call. */
function stubFetch(...statuses: number[]) {
  const fetch = vi.fn(async () => new Response(null, { status: statuses.shift() ?? 500 }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("notifications.send", () => {
  test("posts a signed, minimal payload and records it as sent", async () => {
    const { loanId, send, events } = await setup();
    const fetch = stubFetch(200);
    await send();

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(URL);
    const headers = init.headers as Record<string, string>;
    const rawBody = init.body as string;
    const check = await verifySignature({
      secret: SECRET,
      timestamp: headers["X-LendLoop-Timestamp"],
      signature: headers["X-LendLoop-Signature"],
      rawBody,
      nowSeconds: Date.now() / 1000,
    });
    expect(check).toEqual({ ok: true });

    // The whole payload, so any extra field (an id, the borrower's email) fails.
    const payload = JSON.parse(rawBody);
    expect(payload).toEqual({
      eventId: `notify:${loanId}:loan.requested`,
      event: "loan.requested",
      loan: { toolName: "Ladder", startDate: "2026-12-01", endDate: "2026-12-03" },
      recipient: { name: "Alice", email: "alice@example.test" },
      otherParty: { name: "Bob" }, // name only, never the borrower's email
    });

    const [row] = await events();
    expect(row).toMatchObject({ status: "sent", idempotencyKey: payload.eventId });
  });

  test("a 4xx is permanent: recorded as failed, not retried", async () => {
    const { t, send, events } = await setup();
    const fetch = stubFetch(400);
    await send();
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(fetch).toHaveBeenCalledTimes(1);
    const [row] = await events();
    expect(row.status).toBe("failed");
    expect(row.detail).toContain("HTTP 400 after 1 attempt(s)");
  });

  test("a 5xx is retried, and a later success is recorded once", async () => {
    const { t, send, events } = await setup();
    const fetch = stubFetch(503, 200);
    await send();
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(fetch).toHaveBeenCalledTimes(2);
    const rows = await events();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "sent", detail: "loan.requested -> lender: delivered on attempt 2" });
  });

  test("a 429 is retried", async () => {
    const { t, send, events } = await setup();
    const fetch = stubFetch(429, 200);
    await send();
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(fetch).toHaveBeenCalledTimes(2);
    const [row] = await events();
    expect(row.status).toBe("sent");
  });

  test("a network error is retried", async () => {
    const { t, send, events } = await setup();
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await send();
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(fetch).toHaveBeenCalledTimes(2);
    const [row] = await events();
    expect(row.status).toBe("sent");
  });

  test("gives up after 3 attempts", async () => {
    const { t, send, events } = await setup();
    const fetch = stubFetch(503, 503, 503);
    await send();
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(fetch).toHaveBeenCalledTimes(3);
    const [row] = await events();
    expect(row.status).toBe("failed");
    expect(row.detail).toContain("HTTP 503 after 3 attempt(s)");
  });

  test("missing configuration is recorded as failed, nothing is posted", async () => {
    const { send, events } = await setup();
    delete process.env.N8N_WEBHOOK_URL;
    const fetch = stubFetch(200);
    await send();

    expect(fetch).not.toHaveBeenCalled();
    const [row] = await events();
    expect(row.status).toBe("failed");
    expect(row.detail).toContain("is not set");
  });

  test("a recipient without an email is recorded as failed, nothing is posted", async () => {
    const { send, events } = await setup({ lenderEmail: "" });
    const fetch = stubFetch(200);
    await send();

    expect(fetch).not.toHaveBeenCalled();
    const [row] = await events();
    expect(row.status).toBe("failed");
    expect(row.detail).toContain("no email");
  });

  test("an unexpected crash is still recorded as failed", async () => {
    const { send, events } = await setup();
    // Stands in for a bug: signing throws (it runs outside postSigned's try).
    vi.spyOn(crypto.subtle, "importKey").mockRejectedValueOnce(new Error("boom"));
    const fetch = stubFetch(200);
    await send();

    expect(fetch).not.toHaveBeenCalled();
    const [row] = await events();
    expect(row.status).toBe("failed");
    expect(row.detail).toContain("crashed: boom");
  });
});
