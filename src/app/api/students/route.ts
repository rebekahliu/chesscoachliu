import { metric } from "@vercel/functions";
import { connection, NextResponse } from "next/server";
import { getDb } from "@/db";
import { studentClasses, students } from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
  readJsonBody,
} from "@/lib/api-utils";
import { getStudentsSummary, verifyExistingClassIds } from "@/lib/data";
import { studentInputSchema } from "@/lib/validation";

export async function GET() {
  await connection();
  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  const result = await getStudentsSummary();
  if (result.dbStatus.status !== "connected") {
    return NextResponse.json(
      { error: result.dbStatus.message ?? "Database unavailable." },
      { status: 503 }
    );
  }
  return NextResponse.json(
    {
      students: result.students,
      classes: result.classes,
      stats: result.stats,
    },
    { status: 200 }
  );
}

export async function POST(request: Request) {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = studentInputSchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid student payload.",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  try {
    const startedAt = performance.now();
    const db = getDb();
    const isActive = parsed.data.isActive;
    const requestedClassIds = isActive ? parsed.data.classIds : [];
    const validClassIds = await verifyExistingClassIds(requestedClassIds);
    if (validClassIds.length !== requestedClassIds.length) {
      return NextResponse.json(
        { error: "One or more selected classes do not exist." },
        { status: 400 }
      );
    }

    const created = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(students)
        .values({
          name: parsed.data.name,
          gender: parsed.data.gender ?? null,
          isActive,
          uscfId: parsed.data.uscfId ?? null,
          chessComId: parsed.data.chessComId ?? null,
          startDate: parsed.data.startDate ?? null,
          birthday: parsed.data.birthday ?? null,
          grade: parsed.data.grade ?? null,
          city: parsed.data.city ?? null,
        })
        .returning();

      if (validClassIds.length > 0) {
        await tx.insert(studentClasses).values(
          validClassIds.map((classId) => ({
            studentId: row.id,
            classId,
          }))
        );
      }

      return row;
    });

    metric("students.created", 1, { outcome: "success" });
    metric("students.create.duration_ms", performance.now() - startedAt, {
      outcome: "success",
    });

    return NextResponse.json(
      {
        student: {
          id: created.id,
          name: created.name,
          gender: created.gender,
          isActive: created.isActive,
          uscfId: created.uscfId,
          chessComId: created.chessComId,
          uscfSyncedAt: null,
          chessComSyncedAt: null,
          uscfSyncError: null,
          chessComSyncError: null,
          startDate: created.startDate,
          birthday: created.birthday,
          grade: created.grade,
          city: created.city,
          classIds: validClassIds,
          createdAt: created.createdAt.toISOString(),
        },
      },
      { status: 201 }
    );
  } catch (err) {
    metric("students.created", 1, { outcome: "error" });
    return databaseErrorResponse(err);
  }
}
