import { metric } from "@vercel/functions";
import { asc, count, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { households, payments, students } from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
  extractPgErrorCode,
  readJsonBody,
} from "@/lib/api-utils";
import { formatHouseholdLabel } from "@/lib/billing";
import { householdPatchSchema, parsePositiveIntId } from "@/lib/validation";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id: rawId } = await context.params;
  const id = parsePositiveIntId(rawId);
  if (id === null) {
    return NextResponse.json(
      { error: "Invalid household id." },
      { status: 400 }
    );
  }

  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = householdPatchSchema.safeParse(body.data);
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
    const [updated] = await db
      .update(households)
      .set({ parentNames: parsed.data.parentNames })
      .where(eq(households.id, id))
      .returning();

    if (!updated) {
      return NextResponse.json(
        { error: "Household not found." },
        { status: 404 }
      );
    }

    const linkedStudents = await db
      .select({ name: students.name })
      .from(students)
      .where(eq(students.householdId, id))
      .orderBy(asc(students.name));

    metric("households.updated", 1, { outcome: "success" });

    return NextResponse.json(
      {
        household: {
          id: updated.id,
          parentNames: updated.parentNames,
          label: formatHouseholdLabel(
            updated.parentNames,
            linkedStudents.map((s) => s.name)
          ),
        },
      },
      { status: 200 }
    );
  } catch (err) {
    metric("households.updated", 1, { outcome: "error" });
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
    return NextResponse.json(
      { error: "Invalid household id." },
      { status: 400 }
    );
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  try {
    const db = getDb();
    const [{ value: paymentCount }] = await db
      .select({ value: count() })
      .from(payments)
      .where(eq(payments.householdId, id));

    if (paymentCount > 0) {
      return NextResponse.json(
        {
          error:
            "Cannot delete household because it has recorded payments. Delete or reassign its payments first.",
        },
        { status: 409 }
      );
    }

    const [deleted] = await db
      .delete(households)
      .where(eq(households.id, id))
      .returning({ id: households.id });

    if (!deleted) {
      return NextResponse.json(
        { error: "Household not found." },
        { status: 404 }
      );
    }

    metric("households.deleted", 1, { outcome: "success" });
    return NextResponse.json({ deletedId: deleted.id }, { status: 200 });
  } catch (err) {
    if (extractPgErrorCode(err) === "23503") {
      return NextResponse.json(
        {
          error:
            "Cannot delete household because it has recorded payments. Delete or reassign its payments first.",
        },
        { status: 409 }
      );
    }
    return databaseErrorResponse(err);
  }
}
