import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { payments } from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
  extractPgErrorCode,
  readJsonBody,
} from "@/lib/api-utils";
import { parsePositiveIntId, paymentPatchSchema } from "@/lib/validation";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id: rawId } = await context.params;
  const id = parsePositiveIntId(rawId);
  if (id === null) {
    return NextResponse.json({ error: "Invalid payment id." }, { status: 400 });
  }

  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = paymentPatchSchema.safeParse(body.data);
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
    const updateValues: Partial<typeof payments.$inferInsert> = {};
    if (parsed.data.householdId !== undefined)
      updateValues.householdId = parsed.data.householdId;
    if (parsed.data.payerName !== undefined)
      updateValues.payerName = parsed.data.payerName;
    if (parsed.data.datetime !== undefined)
      updateValues.datetime = new Date(parsed.data.datetime);
    if (parsed.data.amount !== undefined)
      updateValues.amount = parsed.data.amount.toFixed(2);
    if (parsed.data.source !== undefined) updateValues.source = parsed.data.source;
    if (parsed.data.note !== undefined) updateValues.note = parsed.data.note;

    const [updated] = await db
      .update(payments)
      .set(updateValues)
      .where(eq(payments.id, id))
      .returning();

    if (!updated) {
      return NextResponse.json({ error: "Payment not found." }, { status: 404 });
    }

    return NextResponse.json(
      {
        payment: {
          id: updated.id,
          householdId: updated.householdId,
          payerName: updated.payerName ?? null,
          datetime: updated.datetime.toISOString(),
          amount: Number(updated.amount),
          source: updated.source,
          note: updated.note ?? null,
        },
      },
      { status: 200 }
    );
  } catch (err) {
    if (extractPgErrorCode(err) === "23503") {
      return NextResponse.json(
        { error: "Selected household does not exist." },
        { status: 400 }
      );
    }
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
    return NextResponse.json({ error: "Invalid payment id." }, { status: 400 });
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  try {
    const db = getDb();
    const [deleted] = await db
      .delete(payments)
      .where(eq(payments.id, id))
      .returning({ id: payments.id });

    if (!deleted) {
      return NextResponse.json({ error: "Payment not found." }, { status: 404 });
    }

    return NextResponse.json({ deletedId: deleted.id }, { status: 200 });
  } catch (err) {
    return databaseErrorResponse(err);
  }
}
