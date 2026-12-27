import { asc, eq } from "drizzle-orm";
import { connection, NextResponse } from "next/server";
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
  enrollmentOverrideCreateSchema,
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

export async function GET(request: Request) {
  await connection();
  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  const { searchParams } = new URL(request.url);
  const rawStudentId = searchParams.get("studentId");
  let studentId: number | null = null;
  if (rawStudentId !== null && rawStudentId.trim() !== "") {
    studentId = parsePositiveIntId(rawStudentId.trim());
    if (studentId === null) {
      return NextResponse.json(
        { error: "Invalid studentId parameter." },
        { status: 400 }
      );
    }
  }

  try {
    const db = getDb();
    const baseQuery = db
      .select()
      .from(enrollmentOverrides)
      .orderBy(
        asc(enrollmentOverrides.startDate),
        asc(enrollmentOverrides.endDate),
        asc(enrollmentOverrides.id)
      );

    const [rows, classRows, studentRows] = await Promise.all([
      studentId !== null
        ? baseQuery.where(eq(enrollmentOverrides.studentId, studentId))
        : baseQuery,
      db.select({ id: classes.id, name: classes.name }).from(classes),
      db.select({ id: students.id, name: students.name }).from(students),
    ]);

    const classNameById = new Map(classRows.map((c) => [c.id, c.name]));
    const studentNameById = new Map(studentRows.map((s) => [s.id, s.name]));

    return NextResponse.json(
      {
        overrides: rows.map((row) =>
          toDto(row, classNameById, studentNameById)
        ),
      },
      { status: 200 }
    );
  } catch (err) {
    return databaseErrorResponse(err);
  }
}

export async function POST(request: Request) {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = enrollmentOverrideCreateSchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "Invalid enrollment override payload.",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  const data = parsed.data;
  const classId = data.kind === "pause" ? null : data.classId;
  const replacesClassId = data.kind === "add" ? null : data.replacesClassId;

  try {
    const db = getDb();
    const [studentRow] = await db
      .select({
        id: students.id,
        name: students.name,
        isActive: students.isActive,
      })
      .from(students)
      .where(eq(students.id, data.studentId));

    if (!studentRow) {
      return NextResponse.json(
        { error: "Selected student does not exist." },
        { status: 400 }
      );
    }
    if (!studentRow.isActive) {
      return NextResponse.json(
        { error: "Cannot schedule class changes for an inactive student." },
        { status: 400 }
      );
    }

    const referencedClassIds = Array.from(
      new Set(
        [classId, replacesClassId].filter(
          (id): id is number => id !== null && id !== undefined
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

    const [existingOverrides, classRows] = await Promise.all([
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
        .where(eq(enrollmentOverrides.studentId, data.studentId)),
      db.select({ id: classes.id, name: classes.name }).from(classes),
    ]);

    const conflict = findEnrollmentOverrideConflict(
      {
        kind: data.kind,
        classId,
        replacesClassId,
        startDate: data.startDate,
        endDate: data.endDate,
      },
      existingOverrides.map((row) => ({
        ...row,
        kind: row.kind as EnrollmentOverrideKind,
      }))
    );

    if (conflict) {
      return NextResponse.json({ error: conflict }, { status: 409 });
    }

    const [created] = await db
      .insert(enrollmentOverrides)
      .values({
        studentId: data.studentId,
        kind: data.kind,
        classId,
        replacesClassId,
        startDate: data.startDate,
        endDate: data.endDate,
        note: data.note ?? null,
      })
      .returning();

    const classNameById = new Map(classRows.map((c) => [c.id, c.name]));
    const studentNameById = new Map([[studentRow.id, studentRow.name]]);

    return NextResponse.json(
      { override: toDto(created, classNameById, studentNameById) },
      { status: 201 }
    );
  } catch (err) {
    if (extractPgErrorCode(err) === "23503") {
      return NextResponse.json(
        { error: "Referenced student or class does not exist." },
        { status: 400 }
      );
    }
    return databaseErrorResponse(err);
  }
}
