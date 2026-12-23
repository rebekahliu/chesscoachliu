import { connection } from "next/server";
import { Suspense } from "react";
import CalendarClient from "@/components/CalendarClient";
import { getWeekCalendarData } from "@/lib/data";

interface CalendarPageProps {
  searchParams: Promise<{ week?: string }>;
}

async function CalendarLoader({
  searchParams,
}: {
  searchParams: Promise<{ week?: string }>;
}) {
  await connection();
  const params = await searchParams;
  const data = await getWeekCalendarData(params.week);

  return (
    <CalendarClient
      dbStatus={data.dbStatus}
      initialCalendar={data.calendar}
      classes={data.classes}
      students={data.students}
      initialAvailabilityRules={data.availabilityRules}
    />
  );
}

export default function CalendarPage({ searchParams }: CalendarPageProps) {
  return (
    <Suspense fallback={<div className="fallback-card">Loading calendar…</div>}>
      <CalendarLoader searchParams={searchParams} />
    </Suspense>
  );
}
