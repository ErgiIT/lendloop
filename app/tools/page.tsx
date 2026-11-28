"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import { Pill, TrustedBadge } from "@/components/Badges";
import { SignedInGate } from "@/components/SignedInGate";
import { CATEGORIES, CATEGORY_LABELS, CONDITION_LABELS, localToday, utcToday, type Category } from "@/lib/ui";
import { useRunWithError } from "@/lib/useRunWithError";

type ToolRow = FunctionReturnType<typeof api.tools.list>[number];

export default function BrowsePage() {
  return (
    <SignedInGate>
      <Browse />
    </SignedInGate>
  );
}

function Browse() {
  const [category, setCategory] = useState<Category | "">("");
  const today = utcToday(); // the server's "today", so "overdue" matches its rules
  const tools = useQuery(api.tools.list, {
    today,
    ...(category ? { category } : {}),
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Browse tools</h1>
        <select
          value={category}
          onChange={(e) => setCategory(e.target.value as Category | "")}
          className="rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm"
        >
          <option value="">All categories</option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {CATEGORY_LABELS[c]}
            </option>
          ))}
        </select>
      </div>

      {tools === undefined ? (
        <p className="text-stone-400">Loading…</p>
      ) : tools.length === 0 ? (
        <p className="text-stone-500">Nothing here yet.</p>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2">
          {tools.map((tool) => (
            <ToolCard key={tool._id} tool={tool} />
          ))}
        </ul>
      )}
    </div>
  );
}

function ToolCard({ tool }: { tool: ToolRow }) {
  return (
    <li className="space-y-3 rounded-lg border border-stone-200 bg-white p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="font-medium">{tool.name}</h2>
          <p className="text-sm text-stone-500">
            {tool.isMine ? "Your listing" : tool.owner.name}
            {!tool.isMine && tool.owner.isTrustedLender && <TrustedBadge />}
          </p>
        </div>
        {tool.overdueSince ? (
          <span className="shrink-0 text-xs font-medium text-rose-700">
            Overdue, still out (due {tool.overdueSince})
          </span>
        ) : tool.onLoanUntil ? (
          <span className="shrink-0 text-xs font-medium text-amber-700">
            On loan until {tool.onLoanUntil}
          </span>
        ) : (
          <span className="shrink-0 text-xs font-medium text-emerald-700">Available</span>
        )}
      </div>

      <div className="flex gap-2">
        <Pill>{CATEGORY_LABELS[tool.category]}</Pill>
        <Pill>{CONDITION_LABELS[tool.condition]}</Pill>
      </div>

      {tool.description && <p className="text-sm text-stone-700">{tool.description}</p>}

      {tool.upcoming.length > 0 && (
        <p className="text-xs text-stone-500">
          Booked: {tool.upcoming.map((b) => `${b.startDate} → ${b.endDate}`).join(", ")}
        </p>
      )}

      {!tool.isMine &&
        (tool.overdueSince ? (
          <p className="border-t border-stone-100 pt-3 text-sm text-stone-500">
            Can be requested again once it&apos;s returned.
          </p>
        ) : (
          <RequestForm toolId={tool._id} />
        ))}
    </li>
  );
}

const later = (a: string, b: string) => (a > b ? a : b);

function RequestForm({ toolId }: { toolId: ToolRow["_id"] }) {
  const request = useMutation(api.loans.request);
  const { error, busy, run } = useRunWithError();
  // Same limits as validateLoanDates: the start may be the user's own "today"
  // (the server allows one day of slack), but the end can't be before UTC today.
  const localDay = localToday();
  const serverDay = utcToday();
  const [startDate, setStartDate] = useState(localDay);
  const [endDate, setEndDate] = useState(later(localDay, serverDay));
  const [sent, setSent] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    // The server re-checks everything; the browser checks are just for UX.
    if (await run(() => request({ toolId, startDate, endDate }))) setSent(true);
  }

  if (sent) {
    return <p className="text-sm text-emerald-700">Request sent. Track it in My requests.</p>;
  }

  return (
    <form onSubmit={onSubmit} className="space-y-2 border-t border-stone-100 pt-3">
      <div className="flex flex-wrap items-end gap-2 text-sm">
        <label className="flex flex-col">
          <span className="text-xs text-stone-500">From</span>
          <input
            type="date"
            required
            min={localDay}
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="rounded-md border border-stone-300 px-2 py-1"
          />
        </label>
        <label className="flex flex-col">
          <span className="text-xs text-stone-500">To</span>
          <input
            type="date"
            required
            min={later(startDate, serverDay)}
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className="rounded-md border border-stone-300 px-2 py-1"
          />
        </label>
        <button
          disabled={busy}
          className="rounded-md bg-emerald-600 px-3 py-1.5 font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
        >
          Request to borrow
        </button>
      </div>
      {error && <p className="text-sm text-rose-700">{error}</p>}
    </form>
  );
}
