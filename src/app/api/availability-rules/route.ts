import { asc } from "drizzle-orm";
import { connection, NextResponse } from "next/server";
import { getDb } from "@/db";
import { availabilityRules } from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
  readJsonBody,
} from "@/lib/api-utils";
import { getAvailabilityRulesList } from "@/lib/data";
import { availabilityRulesPutSchema } from "@/lib/validation";

export async function GET() {
  await connection();
  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  try {
    const rules = await getAvailabilityRulesList();
    return NextResponse.json({ rules }, { status: 200 });
  } catch (err) {
    return databaseErrorResponse(err);
  }
}

export async function PUT(request: Request) {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = availabilityRulesPutSchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ?? "Invalid availability rules payload.",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  const seen = new Set<string>();
  const deduped = parsed.data.rules.filter((r) => {
    const key = `${r.dayOfWeek}|${r.startTime}|${r.endTime}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  try {
    const db = getDb();
    const saved = await db.transaction(async (tx) => {
      await tx.delete(availabilityRules);
      if (deduped.length > 0) {
        await tx.insert(availabilityRules).values(deduped);
      }
      return tx
        .select({
          id: availabilityRules.id,
          dayOfWeek: availabilityRules.dayOfWeek,
          startTime: availabilityRules.startTime,
          endTime: availabilityRules.endTime,
        })
        .from(availabilityRules)
        .orderBy(asc(availabilityRules.dayOfWeek), asc(availabilityRules.startTime));
    });

    return NextResponse.json({ rules: saved }, { status: 200 });
  } catch (err) {
    return databaseErrorResponse(err);
  }
}
