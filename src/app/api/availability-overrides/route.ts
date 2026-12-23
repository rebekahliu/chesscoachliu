import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { availabilityOverrides } from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
  readJsonBody,
} from "@/lib/api-utils";
import { addDaysToIsoDate } from "@/lib/pacific-time";
import { availabilityOverrideCreateSchema } from "@/lib/validation";

export async function POST(request: Request) {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = availabilityOverrideCreateSchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "Invalid availability exception payload.",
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
    const values = Array.from({ length: repeatWeeks }, (_, i) => ({
      seriesId,
      date: addDaysToIsoDate(data.date, i * 7),
      startTime: data.startTime,
      endTime: data.endTime,
      kind: data.kind,
      note: data.note ?? null,
    }));

    const inserted = await db
      .insert(availabilityOverrides)
      .values(values)
      .returning();

    return NextResponse.json({ overrides: inserted, seriesId }, { status: 201 });
  } catch (err) {
    return databaseErrorResponse(err);
  }
}
