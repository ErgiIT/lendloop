"use client";

import { SignInButton, UserButton } from "@clerk/nextjs";
import { Authenticated, AuthLoading, Unauthenticated, useQuery } from "convex/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { api } from "@/convex/_generated/api";
import { TrustedBadge } from "./Badges";

export function Header() {
  return (
    <header className="border-b border-stone-200 bg-white">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3">
        <Link href="/" className="text-lg font-semibold tracking-tight">
          LendLoop
        </Link>
        <div className="flex items-center gap-4 text-sm">
          <AuthLoading>
            <span className="text-stone-400">…</span>
          </AuthLoading>
          <Unauthenticated>
            <SignInButton mode="modal">
              <button className="rounded-md bg-emerald-600 px-3 py-1.5 font-medium text-white hover:bg-emerald-700">
                Sign in to lend or borrow
              </button>
            </SignInButton>
          </Unauthenticated>
          <Authenticated>
            <Nav />
            <UserButton />
          </Authenticated>
        </div>
      </div>
    </header>
  );
}

function Nav() {
  const me = useQuery(api.users.me);
  const pathname = usePathname();

  const links = [
    { href: "/tools", label: "Browse" },
    { href: "/listings", label: "My listings" },
    { href: "/requests", label: "My requests" },
    { href: "/incoming", label: "Incoming" },
  ];
  // Only a convenience: the admin page's queries are protected server-side.
  if (me?.role === "admin") links.push({ href: "/admin", label: "Admin" });

  return (
    <nav className="flex flex-wrap items-center gap-3">
      {links.map((link) => (
        <Link
          key={link.href}
          href={link.href}
          className={
            pathname === link.href
              ? "font-medium text-emerald-700"
              : "text-stone-600 hover:text-stone-900"
          }
        >
          {link.label}
        </Link>
      ))}
      {me?.isTrustedLender && <TrustedBadge />}
    </nav>
  );
}
