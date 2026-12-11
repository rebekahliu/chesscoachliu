import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { classifyDatabaseError, getDb, isDatabaseConfigured } from "@/db";
import { items } from "@/db/schema";
import { serializeItem } from "@/lib/data";
import { parsePositiveIntId, updateItemSchema } from "@/lib/validation";

function databaseErrorResponse(err: unknown) {
  const classified = classifyDatabaseError(err);
  const status =
    classified.code === "DB_UNCONFIGURED" ||
    classified.code === "DB_NEEDS_MIGRATION" ||
    classified.code === "DB_UNREACHABLE"
      ? 503
      : 500;
  return NextResponse.json(
    { code: classified.code, error: classified.message },
    { status }
  );
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id: rawId } = await context.params;
  const id = parsePositiveIntId(rawId);
  if (id === null) {
    return NextResponse.json({ error: "Invalid item id." }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  const parsed = updateItemSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid update payload.",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  if (!isDatabaseConfigured()) {
    return NextResponse.json(
      {
        code: "DB_UNCONFIGURED",
        error:
          "DATABASE_URL is not configured. Copy .env.example to .env.local or connect Neon in Vercel.",
      },
      { status: 503 }
    );
  }

  try {
    const db = getDb();
    const updateValues: Partial<typeof items.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (parsed.data.title !== undefined) {
      updateValues.title = parsed.data.title;
    }
    if (parsed.data.category !== undefined) {
      updateValues.category = parsed.data.category;
    }
    if (parsed.data.completed !== undefined) {
      updateValues.completed = parsed.data.completed;
    }

    const [updated] = await db
      .update(items)
      .set(updateValues)
      .where(eq(items.id, id))
      .returning();

    if (!updated) {
      return NextResponse.json({ error: "Item not found." }, { status: 404 });
    }

    return NextResponse.json({ item: serializeItem(updated) }, { status: 200 });
  } catch (err) {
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
    return NextResponse.json({ error: "Invalid item id." }, { status: 400 });
  }

  if (!isDatabaseConfigured()) {
    return NextResponse.json(
      {
        code: "DB_UNCONFIGURED",
        error:
          "DATABASE_URL is not configured. Copy .env.example to .env.local or connect Neon in Vercel.",
      },
      { status: 503 }
    );
  }

  try {
    const db = getDb();
    const [deleted] = await db
      .delete(items)
      .where(eq(items.id, id))
      .returning({ id: items.id });

    if (!deleted) {
      return NextResponse.json({ error: "Item not found." }, { status: 404 });
    }

    return NextResponse.json({ deletedId: deleted.id }, { status: 200 });
  } catch (err) {
    return databaseErrorResponse(err);
  }
}
