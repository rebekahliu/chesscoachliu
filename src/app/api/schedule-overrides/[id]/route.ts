import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { scheduleOverrides } from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
  readJsonBody,
} from "@/lib/api-utils";
import {
  verifyExistingClassIds,
  verifyExistingStudentIds,
} from "@/lib/data";
import { addDaysToIsoDate, isoDateDiffDays } from "@/lib/pacific-time";
import {
  parsePositiveIntId,
  scheduleOverridePatchSchema,
} from "@/lib/validation";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id: rawId } = await context.params;
  const id = parsePositiveIntId(rawId);
  if (id === null) {
    return NextResponse.json({ error: "Invalid override id." }, { status: 400 });
  }

  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = scheduleOverridePatchSchema.safeParse(body.data);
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

  const { searchParams } = new URL(request.url);
  const scope = searchParams.get("scope") === "series" ? "series" : "single";

  try {
    const db = getDb();
    const [existing] = await db
      .select()
      .from(scheduleOverrides)
      .where(eq(scheduleOverrides.id, id));

    if (!existing) {
      return NextResponse.json({ error: "Override not found." }, { status: 404 });
    }

    const data = parsed.data;
    if (typeof data.classId === "number") {
      const valid = await verifyExistingClassIds([data.classId]);
      if (valid.length === 0) {
        return NextResponse.json(
          { error: "Selected class does not exist." },
          { status: 400 }
        );
      }
    }
    if (typeof data.studentId === "number") {
      const valid = await verifyExistingStudentIds([data.studentId]);
      if (valid.length === 0) {
        return NextResponse.json(
          { error: "Selected student does not exist." },
          { status: 400 }
        );
      }
    }

    const baseUpdate: Partial<typeof scheduleOverrides.$inferInsert> = {};
    if (data.classId !== undefined) baseUpdate.classId = data.classId;
    if (data.studentId !== undefined) baseUpdate.studentId = data.studentId;
    if (data.title !== undefined) baseUpdate.title = data.title;
    if (data.location !== undefined) baseUpdate.location = data.location;
    if (data.targetStartTime !== undefined)
      baseUpdate.targetStartTime = data.targetStartTime;
    if (data.duration !== undefined) baseUpdate.duration = data.duration;
    if (data.note !== undefined) baseUpdate.note = data.note;

    if (scope === "series" && existing.seriesId) {
      const dayDelta =
        data.targetDate && existing.targetDate
          ? isoDateDiffDays(existing.targetDate, data.targetDate)
          : 0;

      const updatedRows = await db.transaction(async (tx) => {
        const seriesRows = await tx
          .select()
          .from(scheduleOverrides)
          .where(eq(scheduleOverrides.seriesId, existing.seriesId!));

        const results = [];
        for (const row of seriesRows) {
          const rowUpdate = { ...baseUpdate };
          if (dayDelta !== 0 && row.targetDate) {
            rowUpdate.targetDate = addDaysToIsoDate(row.targetDate, dayDelta);
          }
          if (Object.keys(rowUpdate).length === 0) {
            results.push(row);
            continue;
          }
          const [updated] = await tx
            .update(scheduleOverrides)
            .set(rowUpdate)
            .where(eq(scheduleOverrides.id, row.id))
            .returning();
          results.push(updated);
        }
        return results;
      });

      return NextResponse.json({ overrides: updatedRows }, { status: 200 });
    }

    if (data.targetDate !== undefined) baseUpdate.targetDate = data.targetDate;
    const [updated] = await db
      .update(scheduleOverrides)
      .set(baseUpdate)
      .where(eq(scheduleOverrides.id, id))
      .returning();

    return NextResponse.json({ overrides: [updated] }, { status: 200 });
  } catch (err) {
    return databaseErrorResponse(err);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id: rawId } = await context.params;
  const id = parsePositiveIntId(rawId);
  if (id === null) {
    return NextResponse.json({ error: "Invalid override id." }, { status: 400 });
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  const { searchParams } = new URL(request.url);
  const scope = searchParams.get("scope") === "series" ? "series" : "single";

  try {
    const db = getDb();
    const [existing] = await db
      .select({ id: scheduleOverrides.id, seriesId: scheduleOverrides.seriesId })
      .from(scheduleOverrides)
      .where(eq(scheduleOverrides.id, id));

    if (!existing) {
      return NextResponse.json({ error: "Override not found." }, { status: 404 });
    }

    if (scope === "series" && existing.seriesId) {
      const deleted = await db
        .delete(scheduleOverrides)
        .where(eq(scheduleOverrides.seriesId, existing.seriesId))
        .returning({ id: scheduleOverrides.id });
      return NextResponse.json(
        { deletedIds: deleted.map((d) => d.id) },
        { status: 200 }
      );
    }

    const [deleted] = await db
      .delete(scheduleOverrides)
      .where(eq(scheduleOverrides.id, id))
      .returning({ id: scheduleOverrides.id });

    return NextResponse.json({ deletedIds: [deleted.id] }, { status: 200 });
  } catch (err) {
    return databaseErrorResponse(err);
  }
}
