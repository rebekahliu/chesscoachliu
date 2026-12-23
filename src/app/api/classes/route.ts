import { connection, NextResponse } from "next/server";
import { getDb } from "@/db";
import { classes, classSchedules } from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
  readJsonBody,
} from "@/lib/api-utils";
import { getClassesWithEnrollment } from "@/lib/data";
import { weekdayOrder } from "@/lib/format";
import { classInputSchema } from "@/lib/validation";

export async function GET() {
  await connection();
  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  const result = await getClassesWithEnrollment();
  if (result.dbStatus.status !== "connected") {
    return NextResponse.json(
      { error: result.dbStatus.message ?? "Database unavailable." },
      { status: 503 }
    );
  }
  return NextResponse.json({ classes: result.classes }, { status: 200 });
}

export async function POST(request: Request) {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = classInputSchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid class payload.",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  try {
    const db = getDb();
    const { created, insertedSchedules } = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(classes)
        .values({
          name: parsed.data.name,
          type: parsed.data.type,
          location: parsed.data.location,
          capacity: parsed.data.capacity,
          duration: parsed.data.duration,
        })
        .returning();

      let scheduleRows: { id: number; dayOfWeek: number; startTime: string }[] = [];
      if (parsed.data.schedules.length > 0) {
        scheduleRows = await tx
          .insert(classSchedules)
          .values(
            parsed.data.schedules.map((s) => ({
              classId: row.id,
              dayOfWeek: s.dayOfWeek,
              startTime: s.startTime,
            }))
          )
          .returning({
            id: classSchedules.id,
            dayOfWeek: classSchedules.dayOfWeek,
            startTime: classSchedules.startTime,
          });
        scheduleRows.sort((a, b) => {
          const dayDiff = weekdayOrder(a.dayOfWeek) - weekdayOrder(b.dayOfWeek);
          if (dayDiff !== 0) return dayDiff;
          return a.startTime.localeCompare(b.startTime);
        });
      }

      return { created: row, insertedSchedules: scheduleRows };
    });

    return NextResponse.json(
      {
        class: {
          ...created,
          schedules: insertedSchedules,
          enrolledCount: 0,
          sessionCount: 0,
          createdAt: created.createdAt.toISOString(),
        },
      },
      { status: 201 }
    );
  } catch (err) {
    return databaseErrorResponse(err);
  }
}
