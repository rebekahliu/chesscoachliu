import { connection, NextResponse } from "next/server";
import { getDb } from "@/db";
import { ratings } from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
  extractPgErrorCode,
  readJsonBody,
} from "@/lib/api-utils";
import { getRatingsList } from "@/lib/data";
import { parsePositiveIntId, ratingInputSchema } from "@/lib/validation";

export async function GET(request: Request) {
  await connection();
  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  const url = new URL(request.url);
  const rawStudentId = url.searchParams.get("studentId");
  let studentId: number | undefined;
  if (rawStudentId !== null) {
    const parsed = parsePositiveIntId(rawStudentId);
    if (parsed === null) {
      return NextResponse.json({ error: "Invalid studentId." }, { status: 400 });
    }
    studentId = parsed;
  }

  try {
    const rows = await getRatingsList(studentId);
    return NextResponse.json({ ratings: rows }, { status: 200 });
  } catch (err) {
    return databaseErrorResponse(err);
  }
}

export async function POST(request: Request) {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = ratingInputSchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid rating payload.",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  try {
    const db = getDb();
    const [created] = await db
      .insert(ratings)
      .values({
        studentId: parsed.data.studentId,
        source: parsed.data.source,
        rating: parsed.data.rating,
        supplementDate: parsed.data.supplementDate ?? null,
        isProvisional: parsed.data.isProvisional ?? null,
        provisionalGames: parsed.data.provisionalGames ?? null,
        recordedAt: parsed.data.recordedAt
          ? new Date(parsed.data.recordedAt)
          : new Date(),
      })
      .returning();

    return NextResponse.json(
      {
        rating: {
          id: created.id,
          studentId: created.studentId,
          source: created.source,
          rating: created.rating,
          supplementDate: created.supplementDate ?? null,
          isProvisional: created.isProvisional ?? null,
          provisionalGames: created.provisionalGames ?? null,
          recordedAt: created.recordedAt.toISOString(),
        },
      },
      { status: 201 }
    );
  } catch (err) {
    if (extractPgErrorCode(err) === "23503") {
      return NextResponse.json(
        { error: "Selected student does not exist." },
        { status: 400 }
      );
    }
    return databaseErrorResponse(err);
  }
}
