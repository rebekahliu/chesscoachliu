import { connection, NextResponse } from "next/server";
import { ensureDatabaseConfigured } from "@/lib/api-utils";
import { getWeekCalendarData } from "@/lib/data";
import { isValidIsoDate } from "@/lib/pacific-time";

export async function GET(request: Request) {
  await connection();
  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  const { searchParams } = new URL(request.url);
  const weekParam = searchParams.get("week");
  if (weekParam && !isValidIsoDate(weekParam)) {
    return NextResponse.json(
      { error: "week parameter must use valid YYYY-MM-DD format." },
      { status: 400 }
    );
  }

  const result = await getWeekCalendarData(weekParam ?? undefined);
  if (result.dbStatus.status !== "connected") {
    return NextResponse.json(
      { error: result.dbStatus.message ?? "Database unavailable." },
      { status: 503 }
    );
  }

  return NextResponse.json(
    {
      calendar: result.calendar,
      classes: result.classes,
      students: result.students,
      availabilityRules: result.availabilityRules,
    },
    { status: 200 }
  );
}
