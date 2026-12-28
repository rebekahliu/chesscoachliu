import { metric } from "@vercel/functions";
import { eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import {
  classes,
  enrollmentOverrides,
  studentClasses,
  students,
} from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
  extractPgErrorCode,
  readJsonBody,
} from "@/lib/api-utils";
import {
  planSingleDateRosterChange,
  type ExistingEnrollmentOverrideRecord,
  type SingleDateRosterActionInput,
} from "@/lib/enrollments";
import type {
  CalendarRosterUndoPayload,
  EnrollmentOverrideKind,
} from "@/lib/types";
import {
  calendarRosterActionSchema,
  calendarRosterUndoSchema,
} from "@/lib/validation";

export async function POST(request: Request) {
  const startedAt = performance.now();
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = calendarRosterActionSchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ?? "Invalid calendar roster action.",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  const data = parsed.data;
  const referencedClassIds = Array.from(
    new Set(
      data.action === "switch"
        ? [data.fromClassId, data.toClassId]
        : [data.classId]
    )
  );

  try {
    const db = getDb();
    const [studentRow, classRows, baseEnrollmentRows, existingOverrideRows] =
      await Promise.all([
        db
          .select({
            id: students.id,
            name: students.name,
            isActive: students.isActive,
          })
          .from(students)
          .where(eq(students.id, data.studentId))
          .then((rows) => rows[0]),
        db
          .select({ id: classes.id, name: classes.name })
          .from(classes)
          .where(inArray(classes.id, referencedClassIds)),
        db
          .select({ classId: studentClasses.classId })
          .from(studentClasses)
          .where(eq(studentClasses.studentId, data.studentId)),
        db
          .select({
            id: enrollmentOverrides.id,
            studentId: enrollmentOverrides.studentId,
            kind: enrollmentOverrides.kind,
            classId: enrollmentOverrides.classId,
            replacesClassId: enrollmentOverrides.replacesClassId,
            startDate: enrollmentOverrides.startDate,
            endDate: enrollmentOverrides.endDate,
            note: enrollmentOverrides.note,
          })
          .from(enrollmentOverrides)
          .where(eq(enrollmentOverrides.studentId, data.studentId)),
      ]);

    if (!studentRow) {
      metric("enrollment_overrides.calendar_action", 1, {
        outcome: "invalid",
        action: data.action,
      });
      return NextResponse.json(
        { error: "Selected student does not exist." },
        { status: 400 }
      );
    }
    if (!studentRow.isActive) {
      metric("enrollment_overrides.calendar_action", 1, {
        outcome: "invalid",
        action: data.action,
      });
      return NextResponse.json(
        { error: "Cannot change class roster for an inactive student." },
        { status: 400 }
      );
    }

    const classNameById = new Map(classRows.map((c) => [c.id, c.name]));
    if (classRows.length !== referencedClassIds.length) {
      metric("enrollment_overrides.calendar_action", 1, {
        outcome: "invalid",
        action: data.action,
      });
      return NextResponse.json(
        { error: "One or more selected classes do not exist." },
        { status: 400 }
      );
    }

    const className =
      data.action === "switch"
        ? (classNameById.get(data.fromClassId) ?? null)
        : (classNameById.get(data.classId) ?? null);
    const targetClassName =
      data.action === "switch"
        ? (classNameById.get(data.toClassId) ?? null)
        : null;

    const planInput: SingleDateRosterActionInput =
      data.action === "switch"
        ? {
            action: "switch",
            studentId: data.studentId,
            fromClassId: data.fromClassId,
            fromDate: data.fromDate,
            toClassId: data.toClassId,
            toDate: data.toDate,
            fromClassName: className,
            toClassName: targetClassName,
            note: data.note ?? null,
          }
        : {
            action: data.action,
            studentId: data.studentId,
            classId: data.classId,
            date: data.date,
            note: data.note ?? null,
          };

    const existingRecords: ExistingEnrollmentOverrideRecord[] =
      existingOverrideRows.map((row) => ({
        id: row.id,
        studentId: row.studentId,
        kind: row.kind as EnrollmentOverrideKind,
        classId: row.classId ?? null,
        replacesClassId: row.replacesClassId ?? null,
        startDate: row.startDate,
        endDate: row.endDate,
        note: row.note ?? null,
      }));

    const planned = planSingleDateRosterChange(
      planInput,
      baseEnrollmentRows.map((r) => r.classId),
      existingRecords
    );

    if (!planned.ok) {
      metric("enrollment_overrides.calendar_action", 1, {
        outcome: planned.status === 409 ? "conflict" : "invalid",
        action: data.action,
      });
      return NextResponse.json(
        { error: planned.error },
        { status: planned.status }
      );
    }

    const { plan } = planned;

    const createdIds = await db.transaction(async (tx) => {
      if (plan.deleteIds.length > 0) {
        await tx
          .delete(enrollmentOverrides)
          .where(inArray(enrollmentOverrides.id, plan.deleteIds));
      }

      if (plan.insertRows.length === 0) {
        return [] as number[];
      }

      const inserted = await tx
        .insert(enrollmentOverrides)
        .values(
          plan.insertRows.map((row) => ({
            studentId: row.studentId,
            kind: row.kind,
            classId: row.classId,
            replacesClassId: row.replacesClassId,
            startDate: row.startDate,
            endDate: row.endDate,
            note: row.note ?? null,
          }))
        )
        .returning({ id: enrollmentOverrides.id });

      return inserted.map((r) => r.id);
    });

    const undo: CalendarRosterUndoPayload = {
      createdIds,
      restoredRows: plan.deletedSnapshots,
    };

    metric("enrollment_overrides.calendar_action", 1, {
      outcome: "success",
      action: data.action,
    });

    return NextResponse.json(
      {
        summary: plan.summary,
        undo,
        studentName: studentRow.name,
        className,
        targetClassName,
      },
      { status: 200 }
    );
  } catch (err) {
    metric("enrollment_overrides.calendar_action", 1, {
      outcome: "error",
      action: data.action,
    });
    if (extractPgErrorCode(err) === "23503") {
      return NextResponse.json(
        { error: "Referenced student or class does not exist." },
        { status: 400 }
      );
    }
    return databaseErrorResponse(err);
  } finally {
    metric(
      "enrollment_overrides.calendar_action.duration_ms",
      Math.round(performance.now() - startedAt),
      { action: data.action }
    );
  }
}

export async function PUT(request: Request) {
  const startedAt = performance.now();
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = calendarRosterUndoSchema.safeParse(body.data);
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
      if (data.createdIds.length > 0) {
        await tx
          .delete(enrollmentOverrides)
          .where(inArray(enrollmentOverrides.id, data.createdIds));
      }

      if (data.restoredRows.length > 0) {
        await tx.insert(enrollmentOverrides).values(
          data.restoredRows.map((row) => ({
            studentId: row.studentId,
            kind: row.kind,
            classId: row.classId,
            replacesClassId: row.replacesClassId,
            startDate: row.startDate,
            endDate: row.endDate,
            note: row.note ?? null,
          }))
        );
      }
    });

    metric("enrollment_overrides.calendar_action_undo", 1, {
      outcome: "success",
    });
    return NextResponse.json({ restored: true }, { status: 200 });
  } catch (err) {
    metric("enrollment_overrides.calendar_action_undo", 1, {
      outcome: "error",
    });
    return databaseErrorResponse(err);
  } finally {
    metric(
      "enrollment_overrides.calendar_action_undo.duration_ms",
      Math.round(performance.now() - startedAt)
    );
  }
}
