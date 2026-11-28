"use client";

import { useState } from "react";
import { errorMessage } from "./ui";

/**
 * Run a mutation and keep its error message (if any) in state.
 *   const { error, busy, run } = useRunWithError();
 *   <button onClick={() => run(() => approve({ loanId }))}>
 */
export function useRunWithError() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<unknown>): Promise<boolean> {
    setError(null);
    setBusy(true);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return { error, busy, run };
}
