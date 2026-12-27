import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { householdPayers } from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
} from "@/lib/api-utils";
import { parsePositiveIntId } from "@/lib/validation";

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id: rawId } = await context.params;
  const id = parsePositiveIntId(rawId);
  if (id === null) {
    return NextResponse.json(
      { error: "Invalid payer mapping id." },
      { status: 400 }
    );
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  try {
    const db = getDb();
    const [deleted] = await db
      .delete(householdPayers)
      .where(eq(householdPayers.id, id))
      .returning({ id: householdPayers.id });

    if (!deleted) {
      return NextResponse.json(
        { error: "Remembered payer not found." },
        { status: 404 }
      );
    }

    return NextResponse.json({ deletedId: deleted.id }, { status: 200 });
  } catch (err) {
    return databaseErrorResponse(err);
  }
}
