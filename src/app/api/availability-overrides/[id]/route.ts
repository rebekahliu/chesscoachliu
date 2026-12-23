import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { availabilityOverrides } from "@/db/schema";
import { databaseErrorResponse, ensureDatabaseConfigured } from "@/lib/api-utils";
import { parsePositiveIntId } from "@/lib/validation";

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id: rawId } = await context.params;
  const id = parsePositiveIntId(rawId);
  if (id === null) {
    return NextResponse.json(
      { error: "Invalid availability exception id." },
      { status: 400 }
    );
  }

  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  const { searchParams } = new URL(request.url);
  const scope = searchParams.get("scope") === "series" ? "series" : "single";

  try {
    const db = getDb();
    const [existing] = await db
      .select({
        id: availabilityOverrides.id,
        seriesId: availabilityOverrides.seriesId,
      })
      .from(availabilityOverrides)
      .where(eq(availabilityOverrides.id, id));

    if (!existing) {
      return NextResponse.json(
        { error: "Availability exception not found." },
        { status: 404 }
      );
    }

    if (scope === "series" && existing.seriesId) {
      const deleted = await db
        .delete(availabilityOverrides)
        .where(eq(availabilityOverrides.seriesId, existing.seriesId))
        .returning({ id: availabilityOverrides.id });
      return NextResponse.json(
        { deletedIds: deleted.map((d) => d.id) },
        { status: 200 }
      );
    }

    const [deleted] = await db
      .delete(availabilityOverrides)
      .where(eq(availabilityOverrides.id, id))
      .returning({ id: availabilityOverrides.id });

    return NextResponse.json({ deletedIds: [deleted.id] }, { status: 200 });
  } catch (err) {
    return databaseErrorResponse(err);
  }
}
