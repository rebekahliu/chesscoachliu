import { connection, NextResponse } from "next/server";
import { getDb } from "@/db";
import { payments } from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
  extractPgErrorCode,
  readJsonBody,
} from "@/lib/api-utils";
import { getPaymentsBookkeeping } from "@/lib/data";
import { paymentInputSchema } from "@/lib/validation";

export async function GET(request: Request) {
  await connection();
  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  const { searchParams } = new URL(request.url);
  const month = searchParams.get("month");

  const result = await getPaymentsBookkeeping(month);
  if (result.dbStatus.status !== "connected") {
    return NextResponse.json(
      { error: result.dbStatus.message ?? "Database unavailable." },
      { status: 503 }
    );
  }
  return NextResponse.json(
    {
      bookkeeping: result.bookkeeping,
      payments: result.payments,
      households: result.households,
      students: result.students,
      summary: result.summary,
    },
    { status: 200 }
  );
}

export async function POST(request: Request) {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = paymentInputSchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid payment payload.",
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
      .insert(payments)
      .values({
        householdId: parsed.data.householdId,
        payerName: parsed.data.payerName ?? null,
        datetime: new Date(parsed.data.datetime),
        amount: parsed.data.amount.toFixed(2),
        source: parsed.data.source,
        note: parsed.data.note ?? null,
      })
      .returning();

    return NextResponse.json(
      {
        payment: {
          id: created.id,
          householdId: created.householdId,
          payerName: created.payerName ?? null,
          datetime: created.datetime.toISOString(),
          amount: Number(created.amount),
          source: created.source,
          note: created.note ?? null,
        },
      },
      { status: 201 }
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
