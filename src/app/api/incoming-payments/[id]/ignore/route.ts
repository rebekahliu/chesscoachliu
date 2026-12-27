import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { incomingPayments } from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
} from "@/lib/api-utils";
import { parsePositiveIntId } from "@/lib/validation";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id: rawId } = await context.params;
  const id = parsePositiveIntId(rawId);
  if (id === null) {
    return NextResponse.json(
      { error: "Invalid incoming payment id." },
      { status: 400 }
    );
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  try {
    const db = getDb();
    const [existing] = await db
      .select({ id: incomingPayments.id, status: incomingPayments.status })
      .from(incomingPayments)
      .where(eq(incomingPayments.id, id));

    if (!existing) {
      return NextResponse.json(
        { error: "Incoming payment not found." },
        { status: 404 }
      );
    }

    if (existing.status !== "pending") {
      return NextResponse.json(
        { error: `Payment was already ${existing.status}.` },
        { status: 409 }
      );
    }

    await db
      .update(incomingPayments)
      .set({ status: "ignored", reviewedAt: new Date() })
      .where(eq(incomingPayments.id, id));

    return NextResponse.json({ ignoredId: id }, { status: 200 });
  } catch (err) {
    return databaseErrorResponse(err);
  }
}
