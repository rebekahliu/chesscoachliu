import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { classes, enrollmentOverrides, students } from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
  extractPgErrorCode,
  readJsonBody,
} from "@/lib/api-utils";
import { verifyExistingClassIds } from "@/lib/data";
import { findEnrollmentOverrideConflict } from "@/lib/enrollments";
import type { EnrollmentOverrideDto, EnrollmentOverrideKind } from "@/lib/types";
import {
  enrollmentOverridePatchSchema,
  parsePositiveIntId,
} from "@/lib/validation";

function toDto(
  row: typeof enrollmentOverrides.$inferSelect,
  classNameById: Map<number, string>,
  studentNameById: Map<number, string>
): EnrollmentOverrideDto {
  return {
    id: row.id,
    studentId: row.studentId,
    studentName: studentNameById.get(row.studentId),
    kind: row.kind as EnrollmentOverrideKind,
    classId: row.classId ?? null,
    className:
      row.classId !== null ? (classNameById.get(row.classId) ?? null) : null,
    replacesClassId: row.replacesClassId ?? null,
    replacesClassName:
      row.replacesClassId !== null
        ? (classNameById.get(row.replacesClassId) ?? null)
        : null,
    startDate: row.startDate,
    endDate: row.endDate,
    note: row.note ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id: rawId } = await context.params;
  const id = parsePositiveIntId(rawId);
  if (id === null) {
    return NextResponse.json(
      { error: "Invalid enrollment override id." },
      { status: 400 }
    );
  }

  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = enrollmentOverridePatchSchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid update payload.",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  try {
    const db = getDb();
    const [existing] = await db
      .select()
      .from(enrollmentOverrides)
      .where(eq(enrollmentOverrides.id, id));

    if (!existing) {
      return NextResponse.json(
        { error: "Scheduled class change not found." },
        { status: 404 }
      );
    }

    const data = parsed.data;
    const nextKind = (data.kind ?? existing.kind) as EnrollmentOverrideKind;
    const rawClassId =
      data.classId !== undefined ? data.classId : existing.classId;
    const rawReplacesClassId =
      data.replacesClassId !== undefined
        ? data.replacesClassId
        : existing.replacesClassId;

    const nextClassId = nextKind === "pause" ? null : rawClassId;
    const nextReplacesClassId = nextKind === "add" ? null : rawReplacesClassId;
    const nextStartDate = data.startDate ?? existing.startDate;
    const nextEndDate = data.endDate ?? existing.endDate;
    const nextNote = data.note !== undefined ? data.note : existing.note;

    if (nextStartDate > nextEndDate) {
      return NextResponse.json(
        { error: "End date must be on or after start date." },
        { status: 400 }
      );
    }

    if (nextKind === "switch") {
      if (nextClassId === null || nextReplacesClassId === null) {
        return NextResponse.json(
          {
            error:
              "Both the original class and the target class are required for a switch.",
          },
          { status: 400 }
        );
      }
      if (nextClassId === nextReplacesClassId) {
        return NextResponse.json(
          {
            error:
              "Target class must be different from the class being replaced.",
          },
          { status: 400 }
        );
      }
    } else if (nextKind === "add" && nextClassId === null) {
      return NextResponse.json(
        { error: "Class is required for a temporary add." },
        { status: 400 }
      );
    } else if (nextKind === "pause" && nextReplacesClassId === null) {
      return NextResponse.json(
        { error: "Class to pause is required for a temporary pause." },
        { status: 400 }
      );
    }

    const [studentRow] = await db
      .select({
        id: students.id,
        name: students.name,
        isActive: students.isActive,
      })
      .from(students)
      .where(eq(students.id, existing.studentId));

    if (!studentRow || !studentRow.isActive) {
      return NextResponse.json(
        { error: "Cannot edit scheduled class changes for an inactive student." },
        { status: 400 }
      );
    }

    const referencedClassIds = Array.from(
      new Set(
        [nextClassId, nextReplacesClassId].filter(
          (cid): cid is number => cid !== null
        )
      )
    );
    const validClassIds = await verifyExistingClassIds(referencedClassIds);
    if (validClassIds.length !== referencedClassIds.length) {
      return NextResponse.json(
        { error: "One or more selected classes do not exist." },
        { status: 400 }
      );
    }

    const [studentOverrides, classRows] = await Promise.all([
      db
        .select({
          id: enrollmentOverrides.id,
          kind: enrollmentOverrides.kind,
          classId: enrollmentOverrides.classId,
          replacesClassId: enrollmentOverrides.replacesClassId,
          startDate: enrollmentOverrides.startDate,
          endDate: enrollmentOverrides.endDate,
        })
        .from(enrollmentOverrides)
        .where(eq(enrollmentOverrides.studentId, existing.studentId)),
      db.select({ id: classes.id, name: classes.name }).from(classes),
    ]);

    const conflict = findEnrollmentOverrideConflict(
      {
        kind: nextKind,
        classId: nextClassId,
        replacesClassId: nextReplacesClassId,
        startDate: nextStartDate,
        endDate: nextEndDate,
      },
      studentOverrides.map((row) => ({
        ...row,
        kind: row.kind as EnrollmentOverrideKind,
      })),
      existing.id
    );

    if (conflict) {
      return NextResponse.json({ error: conflict }, { status: 409 });
    }

    const [updated] = await db
      .update(enrollmentOverrides)
      .set({
        kind: nextKind,
        classId: nextClassId,
        replacesClassId: nextReplacesClassId,
        startDate: nextStartDate,
        endDate: nextEndDate,
        note: nextNote ?? null,
      })
      .where(eq(enrollmentOverrides.id, id))
      .returning();

    const classNameById = new Map(classRows.map((c) => [c.id, c.name]));
    const studentNameById = new Map([[studentRow.id, studentRow.name]]);

    return NextResponse.json(
      { override: toDto(updated, classNameById, studentNameById) },
      { status: 200 }
    );
  } catch (err) {
    if (extractPgErrorCode(err) === "23503") {
      return NextResponse.json(
        { error: "Referenced class does not exist." },
        { status: 400 }
      );
    }
    return databaseErrorResponse(err);
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id: rawId } = await context.params;
  const id = parsePositiveIntId(rawId);
  if (id === null) {
    return NextResponse.json(
      { error: "Invalid enrollment override id." },
      { status: 400 }
    );
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  try {
    const db = getDb();
    const [deleted] = await db
      .delete(enrollmentOverrides)
      .where(eq(enrollmentOverrides.id, id))
      .returning({ id: enrollmentOverrides.id });

    if (!deleted) {
      return NextResponse.json(
        { error: "Scheduled class change not found." },
        { status: 404 }
      );
    }

    return NextResponse.json({ deletedId: deleted.id }, { status: 200 });
  } catch (err) {
    return databaseErrorResponse(err);
  }
}
