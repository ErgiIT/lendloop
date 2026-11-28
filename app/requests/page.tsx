"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { ActionButton, LoanCard, type LoanRow } from "@/components/LoanCard";
import { SignedInGate } from "@/components/SignedInGate";
import { utcToday } from "@/lib/ui";
import { useRunWithError } from "@/lib/useRunWithError";

export default function RequestsPage() {
  return (
    <SignedInGate>
      <Requests />
    </SignedInGate>
  );
}

function Requests() {
  const loans = useQuery(api.loans.myRequests);
  const today = utcToday(); // the server's "today", so badges match its rules

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">My requests</h1>
      {loans === undefined ? (
        <p className="text-stone-400">Loading…</p>
      ) : loans.length === 0 ? (
        <p className="text-stone-500">You haven&apos;t asked to borrow anything yet.</p>
      ) : (
        <ul className="space-y-3">
          {loans.map((loan) => (
            <RequestRow key={loan._id} loan={loan} today={today} />
          ))}
        </ul>
      )}
    </div>
  );
}

function RequestRow({ loan, today }: { loan: LoanRow; today: string }) {
  const cancel = useMutation(api.loans.cancel);
  const { error, busy, run } = useRunWithError();

  return (
    <LoanCard
      loan={loan}
      today={today}
      show="lender"
      error={error}
      actions={
        loan.status === "pending" && (
          <ActionButton tone="danger" disabled={busy} onClick={() => run(() => cancel({ loanId: loan._id }))}>
            Cancel request
          </ActionButton>
        )
      }
    />
  );
}
