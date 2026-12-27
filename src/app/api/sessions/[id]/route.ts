import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { classes, sessions, sessionStudents } from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
  readJsonBody,
} from "@/lib/api-utils";
import { verifyExistingStudentIds } from "@/lib/data";
import { parsePositiveIntId, sessionPatchSchema } from "@/lib/validation";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id: rawId } = await context.params;
  const id = parsePositiveIntId(rawId);
  if (id === null) {
    return NextResponse.json({ error: "Invalid session id." }, { status: 400 });
  }

  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = sessionPatchSchema.safeParse(body.data);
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

    let targetClass: { id: number; name: string } | null = null;
    if (parsed.data.classId !== undefined && parsed.data.classId !== null) {
      const [cls] = await db
        .select({ id: classes.id, name: classes.name })
        .from(classes)
        .where(eq(classes.id, parsed.data.classId));
      if (!cls) {
        return NextResponse.json(
          { error: "Selected class does not exist." },
          { status: 400 }
        );
      }
      targetClass = cls;
    }

    let validStudentIds: number[] | undefined;
    if (parsed.data.studentIds !== undefined) {
      validStudentIds = await verifyExistingStudentIds(parsed.data.studentIds);
      if (validStudentIds.length !== parsed.data.studentIds.length) {
        return NextResponse.json(
          { error: "One or more selected students do not exist." },
          { status: 400 }
        );
      }
    }

    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(sessions)
        .where(eq(sessions.id, id));
      if (!existing) return null;

      let existingClass: { id: number; name: string } | null = null;
      if (
        parsed.data.classId === undefined &&
        existing.classId !== null &&
        (existing.className === null || existing.title === null)
      ) {
        const [cls] = await tx
          .select({ id: classes.id, name: classes.name })
          .from(classes)
          .where(eq(classes.id, existing.classId));
        existingClass = cls ?? null;
      }

      const updateValues: Partial<typeof sessions.$inferInsert> = {};
      if (parsed.data.classId !== undefined) {
        updateValues.classId = parsed.data.classId;
        if (parsed.data.classId !== null && targetClass) {
          updateValues.className =
            parsed.data.className !== undefined
              ? parsed.data.className
              : targetClass.name;
          if (parsed.data.title !== undefined) {
            updateValues.title = parsed.data.title ?? targetClass.name;
          } else if (!existing.title) {
            updateValues.title = targetClass.name;
          }
        } else {
          if (parsed.data.className !== undefined) {
            updateValues.className = parsed.data.className;
          } else if (existing.classId !== null) {
            updateValues.className = null;
          }
          if (parsed.data.title !== undefined) {
            updateValues.title = parsed.data.title;
          }
        }
      } else {
        if (parsed.data.className !== undefined) {
          updateValues.className = parsed.data.className;
        } else if (existing.className === null && existingClass) {
          updateValues.className = existingClass.name;
        }
        if (parsed.data.title !== undefined) {
          updateValues.title = parsed.data.title;
        } else if (existing.title === null && existingClass) {
          updateValues.title = existingClass.name;
        }
      }
      if (parsed.data.datetime !== undefined)
        updateValues.datetime = new Date(parsed.data.datetime);
      if (parsed.data.duration !== undefined)
        updateValues.duration = parsed.data.duration;
      if (parsed.data.pricePerStudent !== undefined)
        updateValues.pricePerStudent =
          parsed.data.pricePerStudent !== null
            ? parsed.data.pricePerStudent.toFixed(2)
            : null;

      let row;
      if (Object.keys(updateValues).length > 0) {
        const [res] = await tx
          .update(sessions)
          .set(updateValues)
          .where(eq(sessions.id, id))
          .returning();
        row = res;
      } else {
        row = existing;
      }

      if (!row) return null;

      if (validStudentIds !== undefined) {
        await tx
          .delete(sessionStudents)
          .where(eq(sessionStudents.sessionId, id));
        if (validStudentIds.length > 0) {
          await tx.insert(sessionStudents).values(
            validStudentIds.map((studentId) => ({
              sessionId: id,
              studentId,
            }))
          );
        }
      }

      return row;
    });

    if (!updated) {
      return NextResponse.json({ error: "Session not found." }, { status: 404 });
    }

    const priceOverride =
      updated.pricePerStudent !== null && updated.pricePerStudent !== undefined
        ? Number(updated.pricePerStudent)
        : null;

    return NextResponse.json(
      {
        session: {
          id: updated.id,
          classId: updated.classId,
          className: updated.className ?? null,
          title: updated.title ?? null,
          datetime: updated.datetime.toISOString(),
          durationOverride: updated.duration ?? null,
          pricePerStudentOverride: priceOverride,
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
    return NextResponse.json({ error: "Invalid session id." }, { status: 400 });
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  try {
    const db = getDb();
    const [deleted] = await db
      .delete(sessions)
      .where(eq(sessions.id, id))
      .returning({ id: sessions.id });

    if (!deleted) {
      return NextResponse.json({ error: "Session not found." }, { status: 404 });
    }

    return NextResponse.json({ deletedId: deleted.id }, { status: 200 });
  } catch (err) {
    return databaseErrorResponse(err);
  }
}
