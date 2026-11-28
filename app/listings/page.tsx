"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { Doc } from "@/convex/_generated/dataModel";
import { api } from "@/convex/_generated/api";
import { Pill } from "@/components/Badges";
import { SignedInGate } from "@/components/SignedInGate";
import {
  CATEGORIES,
  CATEGORY_LABELS,
  CONDITIONS,
  CONDITION_LABELS,
  type Category,
  type Condition,
} from "@/lib/ui";
import { useRunWithError } from "@/lib/useRunWithError";

export default function ListingsPage() {
  return (
    <SignedInGate>
      <Listings />
    </SignedInGate>
  );
}

function Listings() {
  const tools = useQuery(api.tools.myListings);
  const create = useMutation(api.tools.create);

  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <h1 className="text-2xl font-semibold">My listings</h1>
        <div className="rounded-lg border border-stone-200 bg-white p-4">
          <h2 className="mb-3 font-medium">List a new tool</h2>
          <ToolForm submitLabel="Add listing" onSubmit={(values) => create(values)} resetOnSuccess />
        </div>
      </section>

      <section>
        {tools === undefined ? (
          <p className="text-stone-400">Loading…</p>
        ) : tools.length === 0 ? (
          <p className="text-stone-500">You haven&apos;t listed anything yet.</p>
        ) : (
          <ul className="space-y-3">
            {tools.map((tool) => (
              <ListingRow key={tool._id} tool={tool} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function ListingRow({ tool }: { tool: Doc<"tools"> }) {
  const update = useMutation(api.tools.update);
  const remove = useMutation(api.tools.remove);
  const { error, busy, run } = useRunWithError();
  const [editing, setEditing] = useState(false);

  if (editing) {
    return (
      <li className="rounded-lg border border-stone-200 bg-white p-4">
        <ToolForm
          initial={tool}
          submitLabel="Save"
          onSubmit={async (values) => {
            await update({ toolId: tool._id, ...values });
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      </li>
    );
  }

  return (
    <li className="space-y-2 rounded-lg border border-stone-200 bg-white p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="font-medium">{tool.name}</h2>
          <div className="flex gap-2">
            <Pill>{CATEGORY_LABELS[tool.category]}</Pill>
            <Pill>{CONDITION_LABELS[tool.condition]}</Pill>
          </div>
        </div>
        <div className="flex shrink-0 gap-2 text-sm">
          <button
            onClick={() => setEditing(true)}
            className="rounded-md border border-stone-300 px-3 py-1 hover:bg-stone-50"
          >
            Edit
          </button>
          <button
            disabled={busy}
            onClick={() => {
              if (confirm(`Remove "${tool.name}"? Open requests for it will be cancelled.`)) {
                run(() => remove({ toolId: tool._id }));
              }
            }}
            className="rounded-md border border-rose-300 px-3 py-1 text-rose-700 hover:bg-rose-50 disabled:opacity-50"
          >
            Remove
          </button>
        </div>
      </div>
      {tool.description && <p className="text-sm text-stone-700">{tool.description}</p>}
      {error && <p className="text-sm text-rose-700">{error}</p>}
    </li>
  );
}

type ToolValues = {
  name: string;
  category: Category;
  condition: Condition;
  description: string;
};

function ToolForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
  resetOnSuccess = false,
}: {
  initial?: ToolValues;
  submitLabel: string;
  onSubmit: (values: ToolValues) => Promise<unknown>;
  onCancel?: () => void;
  resetOnSuccess?: boolean;
}) {
  const empty: ToolValues = { name: "", category: "power_tools", condition: "good", description: "" };
  const [values, setValues] = useState<ToolValues>(
    initial
      ? {
          name: initial.name,
          category: initial.category,
          condition: initial.condition,
          description: initial.description,
        }
      : empty,
  );
  const { error, busy, run } = useRunWithError();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const ok = await run(() => onSubmit(values));
    if (ok && resetOnSuccess) setValues(empty);
  }

  const input = "w-full rounded-md border border-stone-300 px-3 py-1.5 text-sm";

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="space-y-1 sm:col-span-3">
          <span className="text-xs text-stone-500">Name</span>
          <input
            required
            minLength={2}
            maxLength={80}
            value={values.name}
            onChange={(e) => setValues({ ...values, name: e.target.value })}
            placeholder="e.g. Cordless drill"
            className={input}
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs text-stone-500">Category</span>
          <select
            value={values.category}
            onChange={(e) => setValues({ ...values, category: e.target.value as Category })}
            className={input}
          >
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="text-xs text-stone-500">Condition</span>
          <select
            value={values.condition}
            onChange={(e) => setValues({ ...values, condition: e.target.value as Condition })}
            className={input}
          >
            {CONDITIONS.map((c) => (
              <option key={c} value={c}>
                {CONDITION_LABELS[c]}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 sm:col-span-3">
          <span className="text-xs text-stone-500">Description (optional)</span>
          <textarea
            maxLength={500}
            rows={2}
            value={values.description}
            onChange={(e) => setValues({ ...values, description: e.target.value })}
            className={input}
          />
        </label>
      </div>
      <div className="flex items-center gap-2">
        <button
          disabled={busy}
          className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
        >
          {submitLabel}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} className="text-sm text-stone-600 hover:underline">
            Cancel
          </button>
        )}
      </div>
      {error && <p className="text-sm text-rose-700">{error}</p>}
    </form>
  );
}
