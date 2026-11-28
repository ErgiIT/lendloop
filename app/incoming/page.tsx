"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { ActionButton, LoanCard, type LoanRow } from "@/components/LoanCard";
import { SignedInGate } from "@/components/SignedInGate";
import { isExpiredRequest } from "@/convex/lib/loanRules";
import { utcToday } from "@/lib/ui";
import { useRunWithError } from "@/lib/useRunWithError";

export default function IncomingPage() {
  return (
    <SignedInGate>
      <Incoming />
    </SignedInGate>
  );
}

function Incoming() {
  const loans = useQuery(api.loans.incoming);
  const today = utcToday(); // the server's "today", so badges match its rules

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Incoming requests</h1>
      {loans === undefined ? (
        <p className="text-stone-400">Loading…</p>
      ) : loans.length === 0 ? (
        <p className="text-stone-500">Nobody has asked to borrow your tools yet.</p>
      ) : (
        <ul className="space-y-3">
          {loans.map((loan) => (
            <IncomingRow key={loan._id} loan={loan} today={today} />
          ))}
        </ul>
      )}
    </div>
  );
}

function IncomingRow({ loan, today }: { loan: LoanRow; today: string }) {
  const approve = useMutation(api.loans.approve);
  const decline = useMutation(api.loans.decline);
  const markReturned = useMutation(api.loans.markReturned);
  const { error, busy, run } = useRunWithError();
  const loanId = loan._id;

  // The buttons shown follow the state machine in convex/lib/loanRules.ts,
  // but the server enforces it: a stale button just gets a clear error.
  let actions: React.ReactNode = null;
  if (loan.status === "pending") {
    actions = (
      <>
        {!isExpiredRequest(loan, today) && (
          <ActionButton tone="primary" disabled={busy} onClick={() => run(() => approve({ loanId }))}>
            Approve
          </ActionButton>
        )}
        <ActionButton tone="danger" disabled={busy} onClick={() => run(() => decline({ loanId }))}>
          Decline
        </ActionButton>
      </>
    );
  } else if (loan.status === "approved") {
    actions = (
      <ActionButton disabled={busy} onClick={() => run(() => markReturned({ loanId }))}>
        Mark returned
      </ActionButton>
    );
  }

  return <LoanCard loan={loan} today={today} show="borrower" error={error} actions={actions} />;
}
