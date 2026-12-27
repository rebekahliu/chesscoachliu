import { metric } from "@vercel/functions";
import { eq } from "drizzle-orm";
import { connection, NextResponse } from "next/server";
import { getDb } from "@/db";
import { households, students } from "@/db/schema";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
  readJsonBody,
} from "@/lib/api-utils";
import { formatHouseholdLabel } from "@/lib/billing";
import { getHouseholdsList } from "@/lib/data";
import { householdCreateSchema } from "@/lib/validation";

export async function GET() {
  await connection();
  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  try {
    const list = await getHouseholdsList();
    return NextResponse.json({ households: list }, { status: 200 });
  } catch (err) {
    return databaseErrorResponse(err);
  }
}

export async function POST(request: Request) {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = householdCreateSchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid household payload.",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  const startedAt = performance.now();
  try {
    const db = getDb();
    const result = await db.transaction(async (tx) => {
      if (parsed.data.studentId !== undefined) {
        const [st] = await tx
          .select({ id: students.id, name: students.name, isActive: students.isActive })
          .from(students)
          .where(eq(students.id, parsed.data.studentId));
        if (!st) {
          return { kind: "missing_student" as const };
        }

        const [created] = await tx
          .insert(households)
          .values({ parentNames: parsed.data.parentNames })
          .returning();

        await tx
          .update(students)
          .set({ householdId: created.id })
          .where(eq(students.id, st.id));

        return {
          kind: "ok" as const,
          household: {
            id: created.id,
            parentNames: created.parentNames,
            label: formatHouseholdLabel(created.parentNames, [st.name]),
            students: [{ id: st.id, name: st.name, isActive: st.isActive }],
          },
        };
      }

      const [created] = await tx
        .insert(households)
        .values({ parentNames: parsed.data.parentNames })
        .returning();

      return {
        kind: "ok" as const,
        household: {
          id: created.id,
          parentNames: created.parentNames,
          label: formatHouseholdLabel(created.parentNames),
          students: [],
        },
      };
    });

    if (result.kind === "missing_student") {
      return NextResponse.json(
        { error: "Selected student does not exist." },
        { status: 400 }
      );
    }

    metric("households.created", 1, { outcome: "success" });
    metric("households.create.duration_ms", performance.now() - startedAt, {
      outcome: "success",
    });

    return NextResponse.json({ household: result.household }, { status: 201 });
  } catch (err) {
    metric("households.created", 1, { outcome: "error" });
    return databaseErrorResponse(err);
  }
}
