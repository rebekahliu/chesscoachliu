import { connection, NextResponse } from "next/server";
import { getDb } from "@/db";
import { sessions, sessionStudents } from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
  extractPgErrorCode,
  readJsonBody,
} from "@/lib/api-utils";
import { getEffectiveSessionRate } from "@/lib/billing";
import {
  getSessionsList,
  verifyExistingClassIds,
  verifyExistingStudentIds,
} from "@/lib/data";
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
    const [validClassIds, validStudentIds] = await Promise.all([
      verifyExistingClassIds([parsed.data.classId]),
      verifyExistingStudentIds(parsed.data.studentIds),
    ]);

    if (validClassIds.length === 0) {
      return NextResponse.json(
        { error: "Selected class does not exist." },
        { status: 400 }
      );
    }
    if (validStudentIds.length !== parsed.data.studentIds.length) {
      return NextResponse.json(
        { error: "One or more selected students do not exist." },
        { status: 400 }
      );
    }

    const pricePerStudentValue =
      parsed.data.pricePerStudent !== undefined &&
      parsed.data.pricePerStudent !== null
        ? parsed.data.pricePerStudent.toFixed(2)
        : null;

    const created = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(sessions)
        .values({
          classId: parsed.data.classId,
          datetime: new Date(parsed.data.datetime),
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

    const priceOverride =
      created.pricePerStudent !== null && created.pricePerStudent !== undefined
        ? Number(created.pricePerStudent)
        : null;

    return NextResponse.json(
      {
        session: {
          id: created.id,
          classId: created.classId,
          studentIds: validStudentIds,
          datetime: created.datetime.toISOString(),
          pricePerStudentOverride: priceOverride,
          effectiveRatePerStudent: getEffectiveSessionRate(
            validStudentIds.length,
            priceOverride
          ),
        },
      },
      { status: 201 }
    );
  } catch (err) {
    if (extractPgErrorCode(err) === "23503") {
      return NextResponse.json(
        { error: "Referenced class or student does not exist." },
        { status: 400 }
      );
    }
    return databaseErrorResponse(err);
  }
}
