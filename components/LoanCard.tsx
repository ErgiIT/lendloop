"use client";

import { useEffect, useState } from "react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import { isExpiredRequest, isOverdue } from "@/convex/lib/loanRules";
import { ExpiredBadge, OverdueBadge, StatusBadge, TrustedBadge } from "./Badges";

/** A loan as returned by the list queries (loan + names, see convex/lib/loanView.ts). */
export type LoanRow = FunctionReturnType<typeof api.loans.myRequests>[number];

/**
 * One loan, shown the same way on My requests, Incoming and Admin.
 * `show` picks which party to name; `actions` are the page's own buttons.
 */
export function LoanCard({
  loan,
  today,
  show,
  actions,
  error,
}: {
  loan: LoanRow;
  today: string;
  show: "lender" | "borrower" | "both";
  actions?: React.ReactNode;
  error?: string | null;
}) {
  return (
    <li className="space-y-2 rounded-lg border border-stone-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-medium">{loan.toolName}</h2>
            <StatusBadge status={loan.status} />
            {isOverdue(loan, today) && <OverdueBadge />}
            {isExpiredRequest(loan, today) && <ExpiredBadge />}
            {loan.toolRemoved && <span className="text-xs text-stone-400">(listing removed)</span>}
          </div>
          <p className="text-sm text-stone-600">
            {loan.startDate} → {loan.endDate}
          </p>
          <p className="text-sm text-stone-500">
            {show !== "borrower" && (
              <span>
                Lender: {loan.lenderName}
                {loan.lenderIsTrusted && <TrustedBadge />}
              </span>
            )}
            {show === "both" && <span className="mx-2">·</span>}
            {show !== "lender" && <span>Borrower: {loan.borrowerName}</span>}
          </p>
        </div>
        {actions && <div className="flex shrink-0 gap-2 text-sm">{actions}</div>}
      </div>
      {loan.activity.length > 0 && <ActivityList activity={loan.activity} />}
      {error && <p className="text-sm text-rose-700">{error}</p>}
    </li>
  );
}

/** "Lender notified 1 h ago", "Overdue reminder sent 2 days ago", ... */
function ActivityList({ activity }: { activity: LoanRow["activity"] }) {
  const now = useNow();
  return (
    <ul className="space-y-0.5 border-t border-stone-100 pt-2 text-xs text-stone-500">
      {activity.map((item) => (
        <li key={item.id} className={item.status === "failed" ? "text-rose-700" : undefined}>
          {item.status === "failed" ? "✕" : "✓"} {item.label} {timeAgo(item.at, now)}
        </li>
      ))}
    </ul>
  );
}

/** Current time, refreshed every minute so "2 min ago" doesn't go stale. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

function timeAgo(at: number, now: number) {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now"; // also covers events newer than `now`
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

export function ActionButton({
  onClick,
  disabled,
  tone = "neutral",
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  tone?: "primary" | "danger" | "neutral";
  children: React.ReactNode;
}) {
  const styles = {
    primary: "bg-emerald-600 text-white hover:bg-emerald-700",
    danger: "border border-rose-300 text-rose-700 hover:bg-rose-50",
    neutral: "border border-stone-300 hover:bg-stone-50",
  };
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`rounded-md px-3 py-1 font-medium disabled:opacity-50 ${styles[tone]}`}
    >
      {children}
    </button>
  );
}
