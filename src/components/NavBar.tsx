"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense } from "react";

const NAV_ITEMS = [
  {
    href: "/",
    label: "Students",
    match: (p: string) => p === "/" || p.startsWith("/students"),
  },
  {
    href: "/calendar",
    label: "Calendar",
    match: (p: string) => p.startsWith("/calendar"),
  },
  {
    href: "/sessions",
    label: "Sessions",
    match: (p: string) => p.startsWith("/sessions"),
  },
  {
    href: "/payments",
    label: "Payments",
    match: (p: string) => p.startsWith("/payments"),
  },
];

function ActiveNavLinks() {
  const pathname = usePathname() ?? "/";
  return (
    <>
      {NAV_ITEMS.map((item) => {
        const active = item.match(pathname);
        return (
          <Link
            key={item.href}
            href={item.href}
            className={`nav-link${active ? " nav-link-active" : ""}`}
            aria-current={active ? "page" : undefined}
          >
            {item.label}
          </Link>
        );
      })}
    </>
  );
}

function StaticNavLinks() {
  return (
    <>
      {NAV_ITEMS.map((item) => (
        <Link key={item.href} href={item.href} className="nav-link">
          {item.label}
        </Link>
      ))}
    </>
  );
}

const IS_LOCAL_PROD_DB =
  process.env.NODE_ENV !== "production" &&
  process.env.NEXT_PUBLIC_LOCAL_PROD_DB === "1";
const LOCAL_PROD_DB_HOST =
  process.env.NEXT_PUBLIC_LOCAL_PROD_DB_HOST?.trim() || "";

export default function NavBar() {
  return (
    <header className="site-header">
      {IS_LOCAL_PROD_DB && (
        <div className="prod-db-banner" role="alert">
          <div className="prod-db-banner-inner">
            <span className="prod-db-badge">PROD DB</span>
            <span className="prod-db-message">
              Local dev is connected to the live production database — all changes affect real data.
            </span>
            {LOCAL_PROD_DB_HOST && (
              <span className="prod-db-host mono">{LOCAL_PROD_DB_HOST}</span>
            )}
          </div>
        </div>
      )}
      <div className="nav-inner">
        <Link href="/" className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="currentColor"
              xmlns="http://www.w3.org/2000/svg"
            >
              <path d="M19 21H5v-2h14v2Zm-2-3H7v-1.2c0-1.6.9-3.1 2.4-3.8l.9-.4c1-.5 1.7-1.5 1.7-2.6 0-.6-.2-1.2-.6-1.7L9.8 9.9l-2.3.8-.9-2.2 2.9-1.5L10 5l2.5-2 1.2 1.8c2.6.9 4.3 3.4 4.3 6.2 0 1.9-.3 4.6-1 7Z" />
            </svg>
          </span>
          <span className="brand-text">Chess Coach Liu</span>
        </Link>

        <nav className="nav-links" aria-label="Primary navigation">
          <Suspense fallback={<StaticNavLinks />}>
            <ActiveNavLinks />
          </Suspense>
        </nav>
      </div>
    </header>
  );
}
