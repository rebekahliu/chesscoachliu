import { metric } from "@vercel/functions";
import { and, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { availabilityOverrides, scheduleOverrides } from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
  readJsonBody,
} from "@/lib/api-utils";
import { getWeekCalendarData } from "@/lib/data";
import { isValidIsoDate } from "@/lib/pacific-time";
import type { ClassLocation } from "@/lib/types";
import { cancelDaySchema, cancelDayUndoSchema } from "@/lib/validation";

interface OverrideUndoSnapshot {
  seriesId: string | null;
  kind: "reschedule" | "irregular";
  classId: number | null;
  classScheduleId: number | null;
  studentId: number | null;
  title: string | null;
  location: ClassLocation | null;
  originalDate: string | null;
  targetDate: string | null;
  targetStartTime: string | null;
  duration: number | null;
  note: string | null;
}

export async function POST(request: Request) {
  const startedAt = performance.now();
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = cancelDaySchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid cancel-day payload.",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  const data = parsed.data;

  try {
    const weekData = await getWeekCalendarData(data.date);
    if (weekData.dbStatus.status !== "connected") {
      metric("schedule_overrides.cancel_day", 1, { outcome: "error" });
      return NextResponse.json(
        { error: weekData.dbStatus.message ?? "Database unavailable." },
        { status: 503 }
      );
    }

    const day = weekData.calendar.days.find((d) => d.date === data.date);
    const events = day?.events ?? [];
    const loggedEvents = events.filter((ev) => ev.loggedSession !== null);
    const cancellableEvents = events.filter((ev) => ev.loggedSession === null);

    const db = getDb();
    const txResult = await db.transaction(async (tx) => {
      const createdCancelIds: number[] = [];
      const replacedReschedules: OverrideUndoSnapshot[] = [];
      const deletedIrregulars: OverrideUndoSnapshot[] = [];
      let createdAvailabilityOverrideId: number | null = null;

      for (const ev of cancellableEvents) {
        if (
          ev.source === "permanent" &&
          ev.classScheduleId !== null &&
          ev.originalDate !== null
        ) {
          await tx
            .delete(scheduleOverrides)
            .where(
              and(
                eq(scheduleOverrides.classScheduleId, ev.classScheduleId),
                eq(scheduleOverrides.originalDate, ev.originalDate)
              )
            );

          const [created] = await tx
            .insert(scheduleOverrides)
            .values({
              seriesId: null,
              kind: "cancel",
              classId: ev.classId,
              classScheduleId: ev.classScheduleId,
              studentId: null,
              title: null,
              location: null,
              originalDate: ev.originalDate,
              targetDate: null,
              targetStartTime: null,
              duration: null,
              note: data.note ?? null,
            })
            .returning({ id: scheduleOverrides.id });

          createdCancelIds.push(created.id);
        } else if (ev.source === "rescheduled" && ev.overrideId !== null) {
          const [existing] = await tx
            .select()
            .from(scheduleOverrides)
            .where(eq(scheduleOverrides.id, ev.overrideId));

          if (existing) {
            replacedReschedules.push({
              seriesId: existing.seriesId,
              kind: "reschedule",
              classId: existing.classId,
              classScheduleId: existing.classScheduleId,
              studentId: existing.studentId,
              title: existing.title,
              location: existing.location as ClassLocation | null,
              originalDate: existing.originalDate,
              targetDate: existing.targetDate,
              targetStartTime: existing.targetStartTime,
              duration: existing.duration,
              note: existing.note,
            });
            await tx
              .delete(scheduleOverrides)
              .where(eq(scheduleOverrides.id, existing.id));
          }

          if (ev.classScheduleId !== null && ev.originalDate !== null) {
            await tx
              .delete(scheduleOverrides)
              .where(
                and(
                  eq(scheduleOverrides.classScheduleId, ev.classScheduleId),
                  eq(scheduleOverrides.originalDate, ev.originalDate)
                )
              );

            const [created] = await tx
              .insert(scheduleOverrides)
              .values({
                seriesId: null,
                kind: "cancel",
                classId: ev.classId,
                classScheduleId: ev.classScheduleId,
                studentId: null,
                title: null,
                location: null,
                originalDate: ev.originalDate,
                targetDate: null,
                targetStartTime: null,
                duration: null,
                note: data.note ?? null,
              })
              .returning({ id: scheduleOverrides.id });

            createdCancelIds.push(created.id);
          }
        } else if (ev.source === "irregular" && ev.overrideId !== null) {
          const [existing] = await tx
            .select()
            .from(scheduleOverrides)
            .where(eq(scheduleOverrides.id, ev.overrideId));

          if (existing) {
            deletedIrregulars.push({
              seriesId: existing.seriesId,
              kind: "irregular",
              classId: existing.classId,
              classScheduleId: null,
              studentId: existing.studentId,
              title: existing.title,
              location: existing.location as ClassLocation | null,
              originalDate: null,
              targetDate: existing.targetDate,
              targetStartTime: existing.targetStartTime,
              duration: existing.duration,
              note: existing.note,
            });
            await tx
              .delete(scheduleOverrides)
              .where(eq(scheduleOverrides.id, existing.id));
          }
        }
      }

      if (data.blockAvailability) {
        const [insertedAvail] = await tx
          .insert(availabilityOverrides)
          .values({
            seriesId: null,
            date: data.date,
            startTime: "00:00",
            endTime: "24:00",
            kind: "unavailable",
            note: data.note ?? null,
          })
          .returning({ id: availabilityOverrides.id });

        createdAvailabilityOverrideId = insertedAvail.id;
      }

      return {
        createdCancelIds,
        replacedReschedules,
        deletedIrregulars,
        createdAvailabilityOverrideId,
      };
    });

    metric("schedule_overrides.cancel_day", 1, { outcome: "success" });
    metric(
      "schedule_overrides.cancel_day.classes_cancelled",
      cancellableEvents.length
    );

    return NextResponse.json(
      {
        date: data.date,
        cancelledCount: cancellableEvents.length,
        skippedLoggedCount: loggedEvents.length,
        undo: txResult,
      },
      { status: 200 }
    );
  } catch (err) {
    metric("schedule_overrides.cancel_day", 1, { outcome: "error" });
    return databaseErrorResponse(err);
  } finally {
    metric(
      "schedule_overrides.cancel_day.duration_ms",
      Math.round(performance.now() - startedAt)
    );
  }
}

export async function PUT(request: Request) {
  const startedAt = performance.now();
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = cancelDayUndoSchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid undo payload.",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  const data = parsed.data;

  try {
    const db = getDb();
    await db.transaction(async (tx) => {
      if (data.createdCancelIds.length > 0) {
        await tx
          .delete(scheduleOverrides)
          .where(inArray(scheduleOverrides.id, data.createdCancelIds));
      }

      for (const row of data.replacedReschedules) {
        if (row.classScheduleId && row.originalDate) {
          await tx
            .delete(scheduleOverrides)
            .where(
              and(
                eq(scheduleOverrides.classScheduleId, row.classScheduleId),
                eq(scheduleOverrides.originalDate, row.originalDate)
              )
            );
        }
        await tx.insert(scheduleOverrides).values({
          seriesId: row.seriesId ?? null,
          kind: "reschedule",
          classId: row.classId ?? null,
          classScheduleId: row.classScheduleId ?? null,
          studentId: row.studentId ?? null,
          title: row.title ?? null,
          location: row.location ?? null,
          originalDate: row.originalDate ?? null,
          targetDate: row.targetDate ?? null,
          targetStartTime: row.targetStartTime ?? null,
          duration: row.duration ?? null,
          note: row.note ?? null,
        });
      }

      if (data.deletedIrregulars.length > 0) {
        await tx.insert(scheduleOverrides).values(
          data.deletedIrregulars.map((row) => ({
            seriesId: row.seriesId ?? null,
            kind: "irregular",
            classId: row.classId ?? null,
            classScheduleId: null,
            studentId: row.studentId ?? null,
            title: row.title ?? null,
            location: row.location ?? "online",
            originalDate: null,
            targetDate: row.targetDate ?? null,
            targetStartTime: row.targetStartTime ?? null,
            duration: row.duration ?? 60,
            note: row.note ?? null,
          }))
        );
      }

      if (data.createdAvailabilityOverrideId) {
        await tx
          .delete(availabilityOverrides)
          .where(
            eq(availabilityOverrides.id, data.createdAvailabilityOverrideId)
          );
      }
    });

    metric("schedule_overrides.cancel_day_undo", 1, { outcome: "success" });
    return NextResponse.json({ restored: true }, { status: 200 });
  } catch (err) {
    metric("schedule_overrides.cancel_day_undo", 1, { outcome: "error" });
    return databaseErrorResponse(err);
  } finally {
    metric(
      "schedule_overrides.cancel_day_undo.duration_ms",
      Math.round(performance.now() - startedAt)
    );
  }
}

export async function DELETE(request: Request) {
  const startedAt = performance.now();
  const { searchParams } = new URL(request.url);
  const date = searchParams.get("date");

  if (!isValidIsoDate(date)) {
    return NextResponse.json(
      { error: "date query parameter must use valid YYYY-MM-DD format." },
      { status: 400 }
    );
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  try {
    const db = getDb();
    const deleted = await db
      .delete(scheduleOverrides)
      .where(
        and(
          eq(scheduleOverrides.kind, "cancel"),
          eq(scheduleOverrides.originalDate, date)
        )
      )
      .returning({ id: scheduleOverrides.id });

    metric("schedule_overrides.restore_day", 1, { outcome: "success" });
    return NextResponse.json(
      {
        date,
        restoredCount: deleted.length,
        deletedIds: deleted.map((d) => d.id),
      },
      { status: 200 }
    );
  } catch (err) {
    metric("schedule_overrides.restore_day", 1, { outcome: "error" });
    return databaseErrorResponse(err);
  } finally {
    metric(
      "schedule_overrides.restore_day.duration_ms",
      Math.round(performance.now() - startedAt)
    );
  }
}
