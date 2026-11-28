"use client";

import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { api } from "@/convex/_generated/api";
import { useRunWithError } from "@/lib/useRunWithError";

/**
 * Renders children only once Convex knows who we are AND our `users` row
 * exists. Without this, a page's queries could run in the gap right after
 * sign-in and fail with "You must be signed in."
 *
 * proxy.ts has already redirected signed-out visitors, so the "Please sign in"
 * case below is rare (e.g. session expired while the tab was open).
 */
export function SignedInGate({ children }: { children: React.ReactNode }) {
  const { isLoading, isAuthenticated } = useConvexAuth();
  const me = useQuery(api.users.me, isAuthenticated ? {} : "skip");

  if (isLoading || (isAuthenticated && me === undefined)) {
    return <p className="text-stone-400">Loading…</p>;
  }
  if (!isAuthenticated) return <p className="text-stone-600">Please sign in.</p>;
  if (me === null) return <SettingUpProfile />;
  return <>{children}</>;
}

const SLOW_AFTER_MS = 6_000; // StoreUser's automatic retries are done by then

/**
 * StoreUser creates the profile in the background. Normally this shows for a
 * moment and the page appears. If it's still here after a few seconds, the
 * automatic retries failed, so offer a manual retry with the error message.
 */
function SettingUpProfile() {
  const storeUser = useMutation(api.users.storeUser);
  const { error, busy, run } = useRunWithError();
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const id = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => clearTimeout(id);
  }, []);

  return (
    <div className="space-y-2">
      <p className="text-stone-400">Setting up your profile…</p>
      {slow && (
        <div className="space-y-2 text-sm">
          <p className="text-stone-600">This is taking longer than it should.</p>
          <button
            onClick={() => run(() => storeUser())}
            disabled={busy}
            className="rounded-md border border-stone-300 px-3 py-1 font-medium hover:bg-stone-50 disabled:opacity-50"
          >
            Try again
          </button>
          {error && <p className="text-rose-700">{error}</p>}
        </div>
      )}
    </div>
  );
}
