import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { classSchedules, scheduleOverrides } from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
  extractPgErrorCode,
  readJsonBody,
} from "@/lib/api-utils";
import {
  verifyExistingClassIds,
  verifyExistingStudentIds,
} from "@/lib/data";
import { addDaysToIsoDate } from "@/lib/pacific-time";
import { scheduleOverrideCreateSchema } from "@/lib/validation";

export async function POST(request: Request) {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = scheduleOverrideCreateSchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ?? "Invalid schedule override payload.",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  const data = parsed.data;
  const repeatWeeks = data.repeatWeeks ?? 1;
  const seriesId = repeatWeeks > 1 ? randomUUID() : null;

  try {
    const db = getDb();

    if (data.kind === "reschedule" || data.kind === "cancel") {
      const [slot] = await db
        .select({
          id: classSchedules.id,
          classId: classSchedules.classId,
        })
        .from(classSchedules)
        .where(eq(classSchedules.id, data.classScheduleId));

      if (!slot) {
        return NextResponse.json(
          { error: "Referenced class schedule slot does not exist." },
          { status: 400 }
        );
      }

      const inserted = await db.transaction(async (tx) => {
        const rows = [];
        for (let i = 0; i < repeatWeeks; i++) {
          const origDate = addDaysToIsoDate(data.originalDate, i * 7);
          const targetDate =
            data.kind === "reschedule"
              ? addDaysToIsoDate(data.targetDate, i * 7)
              : null;

          await tx
            .delete(scheduleOverrides)
            .where(
              and(
                eq(scheduleOverrides.classScheduleId, slot.id),
                eq(scheduleOverrides.originalDate, origDate)
              )
            );

          const [created] = await tx
            .insert(scheduleOverrides)
            .values({
              seriesId,
              kind: data.kind,
              classId: slot.classId,
              classScheduleId: slot.id,
              studentId: null,
              title: null,
              location: null,
              originalDate: origDate,
              targetDate,
              targetStartTime:
                data.kind === "reschedule" ? data.targetStartTime : null,
              duration:
                data.kind === "reschedule" ? (data.duration ?? null) : null,
              note: data.note ?? null,
            })
            .returning();

          rows.push(created);
        }
        return rows;
      });

      return NextResponse.json(
        { overrides: inserted, seriesId },
        { status: 201 }
      );
    }

    // kind === "irregular"
    const [validClassIds, validStudentIds] = await Promise.all([
      data.classId ? verifyExistingClassIds([data.classId]) : Promise.resolve([]),
      data.studentId
        ? verifyExistingStudentIds([data.studentId])
        : Promise.resolve([]),
    ]);

    if (data.classId && validClassIds.length === 0) {
      return NextResponse.json(
        { error: "Selected class does not exist." },
        { status: 400 }
      );
    }
    if (data.studentId && validStudentIds.length === 0) {
      return NextResponse.json(
        { error: "Selected student does not exist." },
        { status: 400 }
      );
    }

    const inserted = await db.transaction(async (tx) => {
      const values = Array.from({ length: repeatWeeks }, (_, i) => ({
        seriesId,
        kind: "irregular" as const,
        classId: data.classId ?? null,
        classScheduleId: null,
        studentId: data.studentId ?? null,
        title: data.title ?? null,
        location: data.location ?? "online",
        originalDate: null,
        targetDate: addDaysToIsoDate(data.targetDate, i * 7),
        targetStartTime: data.targetStartTime,
        duration: data.duration ?? 60,
        note: data.note ?? null,
      }));
      return tx.insert(scheduleOverrides).values(values).returning();
    });

    return NextResponse.json({ overrides: inserted, seriesId }, { status: 201 });
  } catch (err) {
    if (extractPgErrorCode(err) === "23503") {
      return NextResponse.json(
        { error: "Referenced class, schedule slot, or student does not exist." },
        { status: 400 }
      );
    }
    return databaseErrorResponse(err);
  }
}
