import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import {
  householdPayers,
  households,
  incomingPayments,
  payments,
} from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
  readJsonBody,
} from "@/lib/api-utils";
import { normalizePayerKey } from "@/lib/payment-matcher";
import {
  approveIncomingPaymentSchema,
  parsePositiveIntId,
} from "@/lib/validation";

export async function POST(
  request: Request,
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

  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = approveIncomingPaymentSchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid approval payload.",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  try {
    const db = getDb();
    const result = await db.transaction(async (tx) => {
      const [incoming] = await tx
        .select()
        .from(incomingPayments)
        .where(eq(incomingPayments.id, id))
        .for("update");

      if (!incoming) {
        return { kind: "not_found" as const };
      }
      if (incoming.status !== "pending") {
        return { kind: "conflict" as const, status: incoming.status };
      }

      const [existingHousehold] = await tx
        .select({ id: households.id })
        .from(households)
        .where(eq(households.id, parsed.data.householdId));
      if (!existingHousehold) {
        return { kind: "bad_household" as const };
      }

      const paymentDatetime = new Date(parsed.data.datetime);
      const payerNameValue =
        parsed.data.payerName ?? incoming.payerName?.trim() ?? null;

      const [created] = await tx
        .insert(payments)
        .values({
          householdId: parsed.data.householdId,
          payerName: payerNameValue || null,
          datetime: paymentDatetime,
          amount: parsed.data.amount.toFixed(2),
          source: parsed.data.source,
          note: parsed.data.note ?? incoming.memo ?? null,
          incomingPaymentId: id,
        })
        .returning({ id: payments.id });

      if (
        parsed.data.rememberPayer &&
        (incoming.payerName || incoming.payerEmail)
      ) {
        const payerNameNorm = normalizePayerKey(incoming.payerName);
        const payerEmailNorm = normalizePayerKey(incoming.payerEmail);
        const displayLabel =
          incoming.payerName?.trim() ||
          incoming.payerEmail?.trim() ||
          "Unknown payer";

        const existingAliases = await tx
          .select()
          .from(householdPayers)
          .where(
            and(
              eq(householdPayers.householdId, parsed.data.householdId),
              eq(householdPayers.source, parsed.data.source)
            )
          );

        const alreadyExists = existingAliases.some(
          (a) =>
            (payerEmailNorm !== null &&
              a.payerEmailNormalized === payerEmailNorm) ||
            (payerNameNorm !== null && a.payerNameNormalized === payerNameNorm)
        );

        if (!alreadyExists && (payerNameNorm || payerEmailNorm)) {
          await tx.insert(householdPayers).values({
            householdId: parsed.data.householdId,
            source: parsed.data.source,
            payerNameNormalized: payerNameNorm,
            payerEmailNormalized: payerEmailNorm,
            displayLabel,
          });
        }
      }

      await tx
        .update(incomingPayments)
        .set({
          status: "approved",
          suggestedHouseholdId: parsed.data.householdId,
          reviewedAt: new Date(),
        })
        .where(eq(incomingPayments.id, id));

      return { kind: "ok" as const, createdPaymentId: created.id };
    });

    if (result.kind === "not_found") {
      return NextResponse.json(
        { error: "Incoming payment not found." },
        { status: 404 }
      );
    }
    if (result.kind === "conflict") {
      return NextResponse.json(
        { error: `Payment was already ${result.status}.` },
        { status: 409 }
      );
    }
    if (result.kind === "bad_household") {
      return NextResponse.json(
        { error: "Selected household does not exist." },
        { status: 400 }
      );
    }

    return NextResponse.json(
      {
        approvedId: id,
        createdPaymentId: result.createdPaymentId,
      },
      { status: 200 }
    );
  } catch (err) {
    return databaseErrorResponse(err);
  }
}
