"use client";

import { useConvexAuth, useMutation } from "convex/react";
import { useEffect } from "react";
import { api } from "@/convex/_generated/api";

const RETRY_DELAYS_MS = [1_000, 3_000]; // two automatic retries after the first try

// Once Convex has accepted the Clerk token, upsert the user into `users`.
// Renders nothing. Mounted once inside ConvexClientProvider.
// A transient failure is retried automatically; if it keeps failing,
// SignedInGate offers a manual retry instead of spinning forever.
export function StoreUser() {
  const { isAuthenticated } = useConvexAuth();
  const storeUser = useMutation(api.users.storeUser);

  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const attempt = (n: number) => {
      storeUser().catch((err) => {
        console.error(`storeUser failed (attempt ${n + 1})`, err);
        if (cancelled || n >= RETRY_DELAYS_MS.length) return;
        timer = setTimeout(() => attempt(n + 1), RETRY_DELAYS_MS[n]);
      });
    };
    attempt(0);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isAuthenticated, storeUser]);

  return null;
}
