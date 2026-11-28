"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import { TrustedBadge } from "@/components/Badges";
import { ActionButton, LoanCard } from "@/components/LoanCard";
import { SignedInGate } from "@/components/SignedInGate";
import { CATEGORY_LABELS, utcToday } from "@/lib/ui";
import { useRunWithError } from "@/lib/useRunWithError";

type AdminUser = FunctionReturnType<typeof api.admin.allUsers>[number];
type AdminTool = FunctionReturnType<typeof api.admin.allTools>[number];

export default function AdminPage() {
  return (
    <SignedInGate>
      <Admin />
    </SignedInGate>
  );
}

function Admin() {
  const me = useQuery(api.users.me);
  const isAdmin = me?.role === "admin";

  // This check only decides what to render. The real protection is
  // requireAdmin inside every admin query and mutation; "skip" just avoids
  // firing queries we know would be refused.
  const users = useQuery(api.admin.allUsers, isAdmin ? {} : "skip");
  const tools = useQuery(api.admin.allTools, isAdmin ? {} : "skip");
  const loans = useQuery(api.admin.allLoans, isAdmin ? {} : "skip");
  const today = utcToday(); // the server's "today", so badges match its rules

  if (!isAdmin) {
    return <p className="text-stone-600">Admins only.</p>;
  }

  return (
    <div className="space-y-10">
      <h1 className="text-2xl font-semibold">Admin</h1>

      <section className="space-y-3">
        <h2 className="text-lg font-medium">Users</h2>
        {users === undefined ? (
          <p className="text-stone-400">Loading…</p>
        ) : (
          <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200 bg-white">
            {users.map((user) => (
              <UserRow key={user._id} user={user} />
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-medium">Listings</h2>
        {tools === undefined ? (
          <p className="text-stone-400">Loading…</p>
        ) : tools.length === 0 ? (
          <p className="text-stone-500">No active listings.</p>
        ) : (
          <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200 bg-white">
            {tools.map((tool) => (
              <ToolRow key={tool._id} tool={tool} />
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-medium">All loans</h2>
        {loans === undefined ? (
          <p className="text-stone-400">Loading…</p>
        ) : loans.length === 0 ? (
          <p className="text-stone-500">No loans yet.</p>
        ) : (
          <ul className="space-y-3">
            {loans.map((loan) => (
              <LoanCard key={loan._id} loan={loan} today={today} show="both" />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function UserRow({ user }: { user: AdminUser }) {
  const setTrusted = useMutation(api.admin.setTrustedLender);
  const { error, busy, run } = useRunWithError();

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div>
        <p className="font-medium">
          {user.name}
          {user.isTrustedLender && <TrustedBadge />}
          {user.role === "admin" && <span className="ml-2 text-xs text-stone-500">admin</span>}
        </p>
        <p className="text-sm text-stone-500">{user.email}</p>
        {error && <p className="text-sm text-rose-700">{error}</p>}
      </div>
      <ActionButton
        disabled={busy}
        onClick={() => run(() => setTrusted({ userId: user._id, isTrustedLender: !user.isTrustedLender }))}
      >
        {user.isTrustedLender ? "Remove Trusted Lender" : "Mark Trusted Lender"}
      </ActionButton>
    </li>
  );
}

function ToolRow({ tool }: { tool: AdminTool }) {
  const remove = useMutation(api.tools.remove);
  const { error, busy, run } = useRunWithError();

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div>
        <p className="font-medium">{tool.name}</p>
        <p className="text-sm text-stone-500">
          {CATEGORY_LABELS[tool.category]} · listed by {tool.ownerName}
        </p>
        {error && <p className="text-sm text-rose-700">{error}</p>}
      </div>
      <ActionButton
        tone="danger"
        disabled={busy}
        onClick={() => {
          if (confirm(`Remove "${tool.name}" from the board?`)) run(() => remove({ toolId: tool._id }));
        }}
      >
        Remove listing
      </ActionButton>
    </li>
  );
}
