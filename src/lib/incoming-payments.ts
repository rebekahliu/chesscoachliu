import { inArray } from "drizzle-orm";
import { getDb } from "@/db";
import {
  householdPayers,
  households,
  incomingPayments,
  students,
} from "@/db/schema";
import { extractPgErrorCode } from "./api-utils";
import { parsePaymentEmail } from "./payment-email-parser";
import { matchIncomingPaymentToHousehold } from "./payment-matcher";
import {
  fetchResendReceivedEmail,
  listResendReceivedEmails,
  matchesAllowedForwarders,
  matchesConfiguredReceivingAddress,
  type ResendReceivedEmail,
} from "./resend-inbound";
import type { IncomingPaymentSource, ResendSyncResultDto } from "./types";

export interface IngestEmailOutcome {
  outcome: "inserted" | "duplicate";
  id?: number;
}

export async function ingestResendEmailRecord(
  emailRecord: ResendReceivedEmail
): Promise<IngestEmailOutcome> {
  const db = getDb();
  const parsed = parsePaymentEmail({
    from: emailRecord.from ?? null,
    subject: emailRecord.subject ?? null,
    text: emailRecord.text ?? null,
    html: emailRecord.html ?? null,
    receivedAt: emailRecord.created_at ?? null,
  });

  const [householdRows, studentRows, payerRows] = await Promise.all([
    db
      .select({
        id: households.id,
        parentNames: households.parentNames,
      })
      .from(households),
    db
      .select({
        id: students.id,
        name: students.name,
        isActive: students.isActive,
        householdId: students.householdId,
      })
      .from(students),
    db
      .select({
        householdId: householdPayers.householdId,
        source: householdPayers.source,
        payerNameNormalized: householdPayers.payerNameNormalized,
        payerEmailNormalized: householdPayers.payerEmailNormalized,
      })
      .from(householdPayers),
  ]);

  const match = matchIncomingPaymentToHousehold(
    parsed,
    payerRows.map((p) => ({
      householdId: p.householdId,
      source: (p.source as IncomingPaymentSource | null) ?? null,
      payerNameNormalized: p.payerNameNormalized,
      payerEmailNormalized: p.payerEmailNormalized,
    })),
    householdRows,
    studentRows
  );

  const receivedAtDate =
    emailRecord.created_at && !Number.isNaN(Date.parse(emailRecord.created_at))
      ? new Date(emailRecord.created_at)
      : new Date();

  try {
    const [inserted] = await db
      .insert(incomingPayments)
      .values({
        status: "pending",
        emailMessageId: emailRecord.id,
        transactionRef: parsed.transactionRef,
        parsedSource: parsed.parsedSource,
        parseStatus: parsed.parseStatus,
        amount: parsed.amount !== null ? parsed.amount.toFixed(2) : null,
        paymentDatetime: parsed.paymentDatetime,
        payerName: parsed.payerName,
        payerEmail: parsed.payerEmail,
        memo: parsed.memo,
        suggestedHouseholdId: match.suggestedHouseholdId,
        matchReason: match.matchReason,
        rawSubject: parsed.rawSubject,
        rawFrom: parsed.rawFrom,
        rawTo: Array.isArray(emailRecord.to) ? emailRecord.to.join(", ") : null,
        rawText: parsed.rawText,
        emailReceivedAt: receivedAtDate,
      })
      .returning({ id: incomingPayments.id });

    return { outcome: "inserted", id: inserted.id };
  } catch (err) {
    if (extractPgErrorCode(err) === "23505") {
      return { outcome: "duplicate" };
    }
    throw err;
  }
}

export async function syncRecentResendEmails(): Promise<ResendSyncResultDto> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("RESEND_API_KEY is not configured.");
  }

  const configuredAddress = process.env.RESEND_RECEIVING_ADDRESS?.trim();
  const allowedForwarders = process.env.ALLOWED_PAYMENT_FORWARDERS?.trim();

  const items = await listResendReceivedEmails(apiKey, 50);
  const matchingItems = items.filter((item) => {
    const addrOk = matchesConfiguredReceivingAddress(item.to, configuredAddress);
    const fromOk = matchesAllowedForwarders(item.from, allowedForwarders);
    return addrOk && fromOk;
  });

  const ignoredAddress = items.length - matchingItems.length;
  const result: ResendSyncResultDto = {
    fetched: items.length,
    matchedAddress: matchingItems.length,
    inserted: 0,
    duplicates: 0,
    ignoredAddress,
    errors: 0,
  };

  if (matchingItems.length === 0) {
    return result;
  }

  const db = getDb();
  const ids = matchingItems.map((i) => i.id);
  const existingRows = await db
    .select({ emailMessageId: incomingPayments.emailMessageId })
    .from(incomingPayments)
    .where(inArray(incomingPayments.emailMessageId, ids));
  const existingSet = new Set(existingRows.map((r) => r.emailMessageId));

  for (const item of matchingItems) {
    if (existingSet.has(item.id)) {
      result.duplicates += 1;
      continue;
    }

    try {
      const fullEmail = await fetchResendReceivedEmail(item.id, apiKey);
      const outcome = await ingestResendEmailRecord(fullEmail);
      if (outcome.outcome === "inserted") {
        result.inserted += 1;
      } else {
        result.duplicates += 1;
      }
    } catch {
      result.errors += 1;
    }
  }

  return result;
}
