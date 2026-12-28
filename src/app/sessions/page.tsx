import { connection } from "next/server";
import { Suspense } from "react";
import SessionsClient from "@/components/SessionsClient";
import { getCurrentYearMonthKey, isValidYearMonthKey } from "@/lib/billing";
import { getSessionsList } from "@/lib/data";

async function SessionsLoader({
  searchParamsPromise,
}: {
  searchParamsPromise: Promise<{ month?: string }>;
}) {
  await connection();
  const [data, sp] = await Promise.all([
    getSessionsList(),
    searchParamsPromise,
  ]);
  const currentMonth = getCurrentYearMonthKey();
  const rawMonth = typeof sp.month === "string" ? sp.month.trim() : "";
  const initialViewMode: "month" | "all" =
    rawMonth.toLowerCase() === "all" ? "all" : "month";
  const initialSelectedMonth = isValidYearMonthKey(rawMonth)
    ? rawMonth
    : currentMonth;

  return (
    <SessionsClient
      dbStatus={data.dbStatus}
      initialSessions={data.sessions}
      classes={data.classes}
      students={data.students}
      enrollmentOverrides={data.enrollmentOverrides}
      currentMonth={currentMonth}
      initialViewMode={initialViewMode}
      initialSelectedMonth={initialSelectedMonth}
    />
  );
}

export default function SessionsPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string }>;
}) {
  return (
    <Suspense fallback={<div className="fallback-card">Loading sessions…</div>}>
      <SessionsLoader searchParamsPromise={searchParams} />
    </Suspense>
  );
}
