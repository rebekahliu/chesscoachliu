import { eq } from "drizzle-orm";
import { connection, NextResponse } from "next/server";
import { getDb } from "@/db";
import {
  classes,
  classSchedules,
  scheduleOverrides,
  sessions,
  sessionStudents,
} from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
  extractPgErrorCode,
  readJsonBody,
} from "@/lib/api-utils";
import {
  getEffectiveSessionDuration,
  getEffectiveSessionRate,
} from "@/lib/billing";
import { getSessionsList, verifyExistingStudentIds } from "@/lib/data";
import { sessionInputSchema } from "@/lib/validation";

export async function GET() {
  await connection();
  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  const result = await getSessionsList();
  if (result.dbStatus.status !== "connected") {
    return NextResponse.json(
      { error: result.dbStatus.message ?? "Database unavailable." },
      { status: 503 }
    );
  }
  return NextResponse.json(
    {
      sessions: result.sessions,
      classes: result.classes,
      students: result.students,
    },
    { status: 200 }
  );
}

export async function POST(request: Request) {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = sessionInputSchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid session payload.",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  try {
    const db = getDb();
    const [classRows, scheduleSlotRows, overrideRows, validStudentIds] =
      await Promise.all([
        typeof parsed.data.classId === "number"
          ? db
              .select({
                id: classes.id,
                duration: classes.duration,
                name: classes.name,
              })
              .from(classes)
              .where(eq(classes.id, parsed.data.classId))
          : Promise.resolve([]),
        typeof parsed.data.classScheduleId === "number"
          ? db
              .select({
                id: classSchedules.id,
                classId: classSchedules.classId,
              })
              .from(classSchedules)
              .where(eq(classSchedules.id, parsed.data.classScheduleId))
          : Promise.resolve([]),
        typeof parsed.data.scheduleOverrideId === "number"
          ? db
              .select({
                id: scheduleOverrides.id,
                classId: scheduleOverrides.classId,
                title: scheduleOverrides.title,
                duration: scheduleOverrides.duration,
              })
              .from(scheduleOverrides)
              .where(eq(scheduleOverrides.id, parsed.data.scheduleOverrideId))
          : Promise.resolve([]),
        verifyExistingStudentIds(parsed.data.studentIds),
      ]);

    let classRow = classRows[0] ?? null;
    const scheduleSlotRow = scheduleSlotRows[0] ?? null;
    const overrideRow = overrideRows[0] ?? null;

    if (typeof parsed.data.classId === "number" && !classRow) {
      return NextResponse.json(
        { error: "Selected class does not exist." },
        { status: 400 }
      );
    }
    if (typeof parsed.data.classScheduleId === "number" && !scheduleSlotRow) {
      return NextResponse.json(
        { error: "Referenced class schedule slot does not exist." },
        { status: 400 }
      );
    }
    if (typeof parsed.data.scheduleOverrideId === "number" && !overrideRow) {
      return NextResponse.json(
        { error: "Referenced calendar occurrence does not exist." },
        { status: 400 }
      );
    }
    if (validStudentIds.length !== parsed.data.studentIds.length) {
      return NextResponse.json(
        { error: "One or more selected students do not exist." },
        { status: 400 }
      );
    }

    const effectiveClassId = classRow?.id ?? overrideRow?.classId ?? null;
    if (effectiveClassId !== null && !classRow) {
      const [linkedClass] = await db
        .select({
          id: classes.id,
          duration: classes.duration,
          name: classes.name,
        })
        .from(classes)
        .where(eq(classes.id, effectiveClassId));
      classRow = linkedClass ?? null;
    }

    const durationToStore =
      parsed.data.duration !== undefined && parsed.data.duration !== null
        ? classRow && parsed.data.duration === classRow.duration
          ? null
          : parsed.data.duration
        : !classRow
          ? (overrideRow?.duration ?? 60)
          : null;

    const titleToStore =
      effectiveClassId === null
        ? (parsed.data.title ?? overrideRow?.title ?? "Irregular session")
        : (parsed.data.title ?? null);

    const pricePerStudentValue =
      parsed.data.pricePerStudent !== undefined &&
      parsed.data.pricePerStudent !== null
        ? parsed.data.pricePerStudent.toFixed(2)
        : null;

    const created = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(sessions)
        .values({
          classId: effectiveClassId,
          classScheduleId: scheduleSlotRow?.id ?? null,
          scheduleOverrideId: overrideRow?.id ?? null,
          title: titleToStore,
          datetime: new Date(parsed.data.datetime),
          duration: durationToStore,
          pricePerStudent: pricePerStudentValue,
        })
        .returning();

      if (validStudentIds.length > 0) {
        await tx.insert(sessionStudents).values(
          validStudentIds.map((studentId) => ({
            sessionId: row.id,
            studentId,
          }))
        );
      }

      return row;
    });

    const durationOverride = created.duration ?? null;
    const effectiveDuration = getEffectiveSessionDuration(
      durationOverride,
      classRow?.duration
    );
    const priceOverride =
      created.pricePerStudent !== null && created.pricePerStudent !== undefined
        ? Number(created.pricePerStudent)
        : null;

    return NextResponse.json(
      {
        session: {
          id: created.id,
          classId: created.classId,
          classScheduleId: created.classScheduleId ?? null,
          scheduleOverrideId: created.scheduleOverrideId ?? null,
          title: created.title ?? null,
          studentIds: validStudentIds,
          datetime: created.datetime.toISOString(),
          durationOverride,
          effectiveDuration,
          pricePerStudentOverride: priceOverride,
          effectiveRatePerStudent: getEffectiveSessionRate(
            validStudentIds.length,
            priceOverride,
            effectiveDuration
          ),
        },
      },
      { status: 201 }
    );
  } catch (err) {
    const pgCode = extractPgErrorCode(err);
    if (pgCode === "23505") {
      return NextResponse.json(
        { error: "This calendar occurrence has already been logged." },
        { status: 409 }
      );
    }
    if (pgCode === "23503") {
      return NextResponse.json(
        { error: "Referenced class or student does not exist." },
        { status: 400 }
      );
    }
    return databaseErrorResponse(err);
  }
}
