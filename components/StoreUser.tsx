"use client";

import { useConvexAuth, useMutation } from "convex/react";
import { useEffect } from "react";
import { api } from "@/convex/_generated/api";

// Once Convex has accepted the Clerk token, upsert the user into `users`.
// Renders nothing. Mounted once inside ConvexClientProvider.
export function StoreUser() {
  const { isAuthenticated } = useConvexAuth();
  const storeUser = useMutation(api.users.storeUser);

  useEffect(() => {
    if (!isAuthenticated) return;
    storeUser().catch((err) => console.error("storeUser failed", err));
  }, [isAuthenticated, storeUser]);

  return null;
}
