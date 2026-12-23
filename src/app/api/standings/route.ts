import { connection, NextResponse } from "next/server";
import { getDb } from "@/db";
import { standings } from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
  extractPgErrorCode,
  readJsonBody,
} from "@/lib/api-utils";
import { getStandingsList } from "@/lib/data";
import { parsePositiveIntId, standingInputSchema } from "@/lib/validation";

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
    const rows = await getStandingsList(studentId);
    return NextResponse.json({ standings: rows }, { status: 200 });
  } catch (err) {
    return databaseErrorResponse(err);
  }
}

export async function POST(request: Request) {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = standingInputSchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid standing payload.",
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
      .insert(standings)
      .values({
        studentId: parsed.data.studentId,
        type: parsed.data.type,
        datetime: new Date(parsed.data.datetime),
        ranking: parsed.data.ranking,
      })
      .returning();

    return NextResponse.json(
      {
        standing: {
          id: created.id,
          studentId: created.studentId,
          type: created.type,
          datetime: created.datetime.toISOString(),
          ranking: created.ranking,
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
