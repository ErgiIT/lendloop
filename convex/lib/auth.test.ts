import { describe, expect, test } from "vitest";
import type { Doc, Id } from "../_generated/dataModel";
import { canRemoveTool, isAdmin, isBorrower, isLender, isToolOwner } from "./auth";

// The pure permission checks take plain documents, so we can build fakes
// without a database. (The require* helpers that load data are covered by the
// convex-test integration tests in convex/permissions.test.ts.)

function user(id: string, role: "user" | "admin" = "user"): Doc<"users"> {
  return {
    _id: id as Id<"users">,
    _creationTime: 0,
    tokenIdentifier: `https://issuer|${id}`,
    name: id,
    email: `${id}@example.test`,
    role,
    isTrustedLender: false,
  };
}

function tool(ownerId: string): Doc<"tools"> {
  return {
    _id: "tool1" as Id<"tools">,
    _creationTime: 0,
    ownerId: ownerId as Id<"users">,
    name: "Drill",
    category: "power_tools",
    condition: "good",
    description: "",
    isRemoved: false,
    createdAt: 0,
  };
}

function loan(lenderId: string, borrowerId: string): Doc<"loans"> {
  return {
    _id: "loan1" as Id<"loans">,
    _creationTime: 0,
    toolId: "tool1" as Id<"tools">,
    lenderId: lenderId as Id<"users">,
    borrowerId: borrowerId as Id<"users">,
    startDate: "2026-12-01",
    endDate: "2026-12-03",
    status: "pending",
    createdAt: 0,
    updatedAt: 0,
  };
}

const alice = user("alice");
const bob = user("bob");
const admin = user("carol", "admin");

describe("isAdmin", () => {
  test("only role=admin is an admin", () => {
    expect(isAdmin(admin)).toBe(true);
    expect(isAdmin(alice)).toBe(false);
  });
});

describe("isToolOwner", () => {
  test("matches on ownerId", () => {
    expect(isToolOwner(alice, tool("alice"))).toBe(true);
    expect(isToolOwner(bob, tool("alice"))).toBe(false);
  });
  test("an admin is NOT the owner (admin powers are separate)", () => {
    expect(isToolOwner(admin, tool("alice"))).toBe(false);
  });
});

describe("canRemoveTool", () => {
  test("owner can remove", () => expect(canRemoveTool(alice, tool("alice"))).toBe(true));
  test("admin can remove anyone's listing", () => expect(canRemoveTool(admin, tool("alice"))).toBe(true));
  test("another user cannot", () => expect(canRemoveTool(bob, tool("alice"))).toBe(false));
});

describe("isLender / isBorrower", () => {
  const l = loan("alice", "bob");
  test("lender is the tool owner on the loan", () => {
    expect(isLender(alice, l)).toBe(true);
    expect(isLender(bob, l)).toBe(false);
  });
  test("borrower is the requester", () => {
    expect(isBorrower(bob, l)).toBe(true);
    expect(isBorrower(alice, l)).toBe(false);
  });
  test("an admin is neither, so cannot approve or return on someone's behalf", () => {
    expect(isLender(admin, l)).toBe(false);
    expect(isBorrower(admin, l)).toBe(false);
  });
});
