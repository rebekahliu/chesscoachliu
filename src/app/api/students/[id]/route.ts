import { metric } from "@vercel/functions";
import { eq } from "drizzle-orm";
import { connection, NextResponse } from "next/server";
import { getDb } from "@/db";
import {
  enrollmentOverrides,
  households,
  studentClasses,
  students,
} from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
  readJsonBody,
} from "@/lib/api-utils";
import {
  getStudentDetail,
  resolveCanonicalCityFromDb,
  verifyExistingClassIds,
} from "@/lib/data";
import { parsePositiveIntId, studentPatchSchema } from "@/lib/validation";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  await connection();
  const { id: rawId } = await context.params;
  const id = parsePositiveIntId(rawId);
  if (id === null) {
    return NextResponse.json({ error: "Invalid student id." }, { status: 400 });
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  const result = await getStudentDetail(id);
  if (result.dbStatus.status !== "connected") {
    return NextResponse.json(
      { error: result.dbStatus.message ?? "Database unavailable." },
      { status: 503 }
    );
  }
  if (!result.student) {
    return NextResponse.json({ error: "Student not found." }, { status: 404 });
  }
  return NextResponse.json({ student: result.student }, { status: 200 });
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id: rawId } = await context.params;
  const id = parsePositiveIntId(rawId);
  if (id === null) {
    return NextResponse.json({ error: "Invalid student id." }, { status: 400 });
  }

  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = studentPatchSchema.safeParse(body.data);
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

  const startedAt = performance.now();
  try {
    const db = getDb();
    let validClassIds: number[] | undefined;
    if (parsed.data.classIds !== undefined) {
      validClassIds = await verifyExistingClassIds(parsed.data.classIds);
      if (validClassIds.length !== parsed.data.classIds.length) {
        return NextResponse.json(
          { error: "One or more selected classes do not exist." },
          { status: 400 }
        );
      }
    }

    if (
      parsed.data.householdId !== undefined &&
      parsed.data.householdId !== null
    ) {
      const [hh] = await db
        .select({ id: households.id })
        .from(households)
        .where(eq(households.id, parsed.data.householdId));
      if (!hh) {
        return NextResponse.json(
          { error: "Selected household does not exist." },
          { status: 400 }
        );
      }
    }

    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({
          isActive: students.isActive,
          uscfId: students.uscfId,
          chessComId: students.chessComId,
        })
        .from(students)
        .where(eq(students.id, id));
      if (!existing) {
        return null;
      }

      const updateValues: Partial<typeof students.$inferInsert> = {};
      if (parsed.data.name !== undefined) updateValues.name = parsed.data.name;
      if (parsed.data.gender !== undefined) updateValues.gender = parsed.data.gender;
      if (parsed.data.isActive !== undefined)
        updateValues.isActive = parsed.data.isActive;
      if (parsed.data.uscfId !== undefined) updateValues.uscfId = parsed.data.uscfId;
      if (parsed.data.chessComId !== undefined)
        updateValues.chessComId = parsed.data.chessComId;
      if (parsed.data.startDate !== undefined)
        updateValues.startDate = parsed.data.startDate;
      if (parsed.data.startingRating !== undefined)
        updateValues.startingRating = parsed.data.startingRating;
      if (parsed.data.birthday !== undefined)
        updateValues.birthday = parsed.data.birthday;
      if (parsed.data.grade !== undefined) updateValues.grade = parsed.data.grade;
      if (parsed.data.householdId !== undefined) {
        updateValues.householdId = parsed.data.householdId;
      }
      if (parsed.data.city !== undefined) {
        updateValues.city = await resolveCanonicalCityFromDb(
          parsed.data.city,
          id
        );
      }

      const nextIsActive = parsed.data.isActive ?? existing.isActive;
      if (existing.isActive && !nextIsActive) {
        updateValues.chessComSyncError = null;
      }
      if (!existing.isActive && nextIsActive) {
        updateValues.uscfOfficialSyncedCycle = null;
        updateValues.uscfStandingsSyncedReportDate = null;
      }

      if (
        parsed.data.uscfId !== undefined &&
        parsed.data.uscfId !== existing.uscfId
      ) {
        updateValues.uscfSyncedAt = null;
        updateValues.uscfSyncError = null;
        updateValues.uscfOfficialSyncedCycle = null;
        updateValues.uscfStandingsSyncedReportDate = null;
        updateValues.uscfLastEventDate = null;
      }
      if (
        parsed.data.chessComId !== undefined &&
        parsed.data.chessComId !== existing.chessComId
      ) {
        updateValues.chessComSyncedAt = null;
        updateValues.chessComSyncError = null;
      }

      let row;
      if (Object.keys(updateValues).length > 0) {
        const [res] = await tx
          .update(students)
          .set(updateValues)
          .where(eq(students.id, id))
          .returning();
        row = res;
      } else {
        const [res] = await tx.select().from(students).where(eq(students.id, id));
        row = res;
      }

      if (!row) {
        return null;
      }

      if (!nextIsActive) {
        await tx.delete(studentClasses).where(eq(studentClasses.studentId, id));
        await tx
          .delete(enrollmentOverrides)
          .where(eq(enrollmentOverrides.studentId, id));
      } else if (validClassIds !== undefined) {
        await tx.delete(studentClasses).where(eq(studentClasses.studentId, id));
        if (validClassIds.length > 0) {
          await tx.insert(studentClasses).values(
            validClassIds.map((classId) => ({
              studentId: id,
              classId,
            }))
          );
        }
      }

      return row;
    });

    if (!updated) {
      metric("students.updated", 1, { outcome: "not_found" });
      metric("students.update.duration_ms", performance.now() - startedAt, {
        outcome: "not_found",
      });
      return NextResponse.json({ error: "Student not found." }, { status: 404 });
    }

    metric("students.updated", 1, { outcome: "success" });
    metric("students.update.duration_ms", performance.now() - startedAt, {
      outcome: "success",
    });

    return NextResponse.json({ student: updated }, { status: 200 });
  } catch (err) {
    metric("students.updated", 1, { outcome: "error" });
    metric("students.update.duration_ms", performance.now() - startedAt, {
      outcome: "error",
    });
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
    return NextResponse.json({ error: "Invalid student id." }, { status: 400 });
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  try {
    const db = getDb();
    const [deleted] = await db
      .delete(students)
      .where(eq(students.id, id))
      .returning({ id: students.id });

    if (!deleted) {
      return NextResponse.json({ error: "Student not found." }, { status: 404 });
    }

    return NextResponse.json({ deletedId: deleted.id }, { status: 200 });
  } catch (err) {
    return databaseErrorResponse(err);
  }
}
