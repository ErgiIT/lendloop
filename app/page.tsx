"use client";

import { Authenticated, Unauthenticated, useQuery } from "convex/react";
import Link from "next/link";
import { SignInButton } from "@clerk/nextjs";
import { api } from "@/convex/_generated/api";
import { CATEGORY_LABELS } from "@/lib/ui";

// Public landing page. Uses tools.listPublic, which returns only name and
// category: no owners, descriptions or availability for signed-out visitors.
export default function Home() {
  const tools = useQuery(api.tools.listPublic);

  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <h1 className="text-3xl font-semibold tracking-tight">
          Borrow what you need. Lend what you don&apos;t.
        </h1>
        <p className="text-stone-600">
          A neighbourhood board for lending drills, ladders, tents and everything in between.
        </p>
        <Unauthenticated>
          <SignInButton mode="modal">
            <button className="rounded-md bg-emerald-600 px-4 py-2 font-medium text-white hover:bg-emerald-700">
              Sign in to lend or borrow
            </button>
          </SignInButton>
        </Unauthenticated>
        <Authenticated>
          <Link
            href="/tools"
            className="inline-block rounded-md bg-emerald-600 px-4 py-2 font-medium text-white hover:bg-emerald-700"
          >
            Browse and borrow →
          </Link>
        </Authenticated>
      </section>

      <section>
        <h2 className="mb-3 text-lg font-medium">On the board right now</h2>
        {tools === undefined ? (
          <p className="text-stone-400">Loading…</p>
        ) : tools.length === 0 ? (
          <p className="text-stone-500">No tools listed yet.</p>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {tools.map((tool, i) => (
              // listPublic deliberately returns no _id, so the index is the key.
              <li
                key={i}
                className="flex items-center justify-between rounded-lg border border-stone-200 bg-white px-4 py-3"
              >
                <span className="font-medium">{tool.name}</span>
                <span className="text-xs text-stone-500">{CATEGORY_LABELS[tool.category]}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
