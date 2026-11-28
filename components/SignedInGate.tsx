"use client";

import { useConvexAuth, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";

/**
 * Renders children only once Convex knows who we are AND our `users` row
 * exists. Without this, a page's queries could run in the gap right after
 * sign-in and fail with "You must be signed in."
 *
 * proxy.ts has already redirected signed-out visitors, so the last case below
 * is rare (e.g. session expired while the tab was open).
 */
export function SignedInGate({ children }: { children: React.ReactNode }) {
  const { isLoading, isAuthenticated } = useConvexAuth();
  const me = useQuery(api.users.me, isAuthenticated ? {} : "skip");

  if (isLoading || (isAuthenticated && me === undefined)) {
    return <p className="text-stone-400">Loading…</p>;
  }
  if (!isAuthenticated) return <p className="text-stone-600">Please sign in.</p>;
  if (me === null) return <p className="text-stone-400">Setting up your profile…</p>;
  return <>{children}</>;
}
