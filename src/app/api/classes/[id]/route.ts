import { and, eq, inArray, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { classes, classSchedules, sessions } from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
  readJsonBody,
} from "@/lib/api-utils";
import { weekdayOrder } from "@/lib/format";
import { classPatchSchema, parsePositiveIntId } from "@/lib/validation";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id: rawId } = await context.params;
  const id = parsePositiveIntId(rawId);
  if (id === null) {
    return NextResponse.json({ error: "Invalid class id." }, { status: 400 });
  }

  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = classPatchSchema.safeParse(body.data);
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
    const updateValues: Partial<typeof classes.$inferInsert> = {};
    if (parsed.data.name !== undefined) updateValues.name = parsed.data.name;
    if (parsed.data.type !== undefined) updateValues.type = parsed.data.type;
    if (parsed.data.location !== undefined)
      updateValues.location = parsed.data.location;
    if (parsed.data.capacity !== undefined)
      updateValues.capacity = parsed.data.capacity;
    if (parsed.data.duration !== undefined)
      updateValues.duration = parsed.data.duration;

    const result = await db.transaction(async (tx) => {
      if (
        parsed.data.duration !== undefined ||
        parsed.data.name !== undefined
      ) {
        const [existing] = await tx
          .select({ name: classes.name, duration: classes.duration })
          .from(classes)
          .where(eq(classes.id, id));
        if (!existing) {
          return null;
        }
        if (
          parsed.data.duration !== undefined &&
          existing.duration !== parsed.data.duration
        ) {
          await tx
            .update(sessions)
            .set({ duration: existing.duration })
            .where(and(eq(sessions.classId, id), isNull(sessions.duration)));
        }
        if (
          parsed.data.name !== undefined &&
          existing.name !== parsed.data.name
        ) {
          await tx
            .update(sessions)
            .set({ className: existing.name })
            .where(and(eq(sessions.classId, id), isNull(sessions.className)));
          await tx
            .update(sessions)
            .set({ title: existing.name })
            .where(and(eq(sessions.classId, id), isNull(sessions.title)));
        }
      }

      let updated: typeof classes.$inferSelect | undefined;
      if (Object.keys(updateValues).length > 0) {
        const [row] = await tx
          .update(classes)
          .set(updateValues)
          .where(eq(classes.id, id))
          .returning();
        updated = row;
      } else {
        const [row] = await tx.select().from(classes).where(eq(classes.id, id));
        updated = row;
      }

      if (!updated) {
        return null;
      }

      if (parsed.data.schedules !== undefined) {
        const existingSchedules = await tx
          .select({
            id: classSchedules.id,
            dayOfWeek: classSchedules.dayOfWeek,
            startTime: classSchedules.startTime,
          })
          .from(classSchedules)
          .where(eq(classSchedules.classId, id));

        const incomingKeys = new Set(
          parsed.data.schedules.map((s) => `${s.dayOfWeek}|${s.startTime}`)
        );
        const existingKeys = new Set(
          existingSchedules.map((s) => `${s.dayOfWeek}|${s.startTime}`)
        );

        const idsToDelete = existingSchedules
          .filter((s) => !incomingKeys.has(`${s.dayOfWeek}|${s.startTime}`))
          .map((s) => s.id);
        const slotsToInsert = parsed.data.schedules.filter(
          (s) => !existingKeys.has(`${s.dayOfWeek}|${s.startTime}`)
        );

        if (idsToDelete.length > 0) {
          await tx
            .delete(classSchedules)
            .where(inArray(classSchedules.id, idsToDelete));
        }
        if (slotsToInsert.length > 0) {
          await tx.insert(classSchedules).values(
            slotsToInsert.map((s) => ({
              classId: id,
              dayOfWeek: s.dayOfWeek,
              startTime: s.startTime,
            }))
          );
        }
      }

      const currentSchedules = await tx
        .select({
          id: classSchedules.id,
          dayOfWeek: classSchedules.dayOfWeek,
          startTime: classSchedules.startTime,
        })
        .from(classSchedules)
        .where(eq(classSchedules.classId, id));

      currentSchedules.sort((a, b) => {
        const dayDiff = weekdayOrder(a.dayOfWeek) - weekdayOrder(b.dayOfWeek);
        if (dayDiff !== 0) return dayDiff;
        return a.startTime.localeCompare(b.startTime);
      });

      return { updated, schedules: currentSchedules };
    });

    if (!result) {
      return NextResponse.json({ error: "Class not found." }, { status: 404 });
    }

    return NextResponse.json(
      {
        class: {
          ...result.updated,
          schedules: result.schedules,
          createdAt: result.updated.createdAt.toISOString(),
        },
      },
      { status: 200 }
    );
  } catch (err) {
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
    return NextResponse.json({ error: "Invalid class id." }, { status: 400 });
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  try {
    const db = getDb();
    const deleted = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({
          id: classes.id,
          name: classes.name,
          duration: classes.duration,
        })
        .from(classes)
        .where(eq(classes.id, id));

      if (!existing) {
        return null;
      }

      await tx
        .update(sessions)
        .set({ className: existing.name })
        .where(and(eq(sessions.classId, id), isNull(sessions.className)));
      await tx
        .update(sessions)
        .set({ title: existing.name })
        .where(and(eq(sessions.classId, id), isNull(sessions.title)));
      await tx
        .update(sessions)
        .set({ duration: existing.duration })
        .where(and(eq(sessions.classId, id), isNull(sessions.duration)));

      const [row] = await tx
        .delete(classes)
        .where(eq(classes.id, id))
        .returning({ id: classes.id });

      return row ?? null;
    });

    if (!deleted) {
      return NextResponse.json({ error: "Class not found." }, { status: 404 });
    }

    return NextResponse.json({ deletedId: deleted.id }, { status: 200 });
  } catch (err) {
    return databaseErrorResponse(err);
  }
}
