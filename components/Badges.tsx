import type { LoanStatus } from "@/lib/ui";

export function TrustedBadge() {
  return (
    <span
      title="Verified by an admin"
      className="ml-1.5 inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800"
    >
      ★ Trusted Lender
    </span>
  );
}

const STATUS_STYLES: Record<LoanStatus, string> = {
  pending: "bg-sky-100 text-sky-800",
  approved: "bg-emerald-100 text-emerald-800",
  declined: "bg-rose-100 text-rose-800",
  cancelled: "bg-stone-200 text-stone-700",
  returned: "bg-violet-100 text-violet-800",
};

export function StatusBadge({ status }: { status: LoanStatus }) {
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium capitalize ${STATUS_STYLES[status]}`}>
      {status}
    </span>
  );
}

export function OverdueBadge() {
  return (
    <span className="rounded-full bg-rose-600 px-2 py-0.5 text-xs font-medium text-white">
      Overdue
    </span>
  );
}

export function ExpiredBadge() {
  return (
    <span
      title="The start date has passed, so this request can only be declined or cancelled"
      className="rounded-full bg-stone-200 px-2 py-0.5 text-xs font-medium text-stone-700"
    >
      Expired
    </span>
  );
}

export function Pill({ children }: { children: React.ReactNode }) {
  return (
    <span className="rounded-full bg-stone-100 px-2 py-0.5 text-xs text-stone-700">{children}</span>
  );
}
