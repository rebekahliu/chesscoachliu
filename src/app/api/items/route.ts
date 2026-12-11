import { connection, NextResponse } from "next/server";
import { classifyDatabaseError, getDb, isDatabaseConfigured } from "@/db";
import { items } from "@/db/schema";
import { listItems, serializeItem } from "@/lib/data";
import { createItemSchema } from "@/lib/validation";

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

export async function GET() {
  await connection();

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
    const rows = await listItems();
    return NextResponse.json({ items: rows }, { status: 200 });
  } catch (err) {
    return databaseErrorResponse(err);
  }
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  const parsed = createItemSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid item payload.",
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
    const [created] = await db
      .insert(items)
      .values({
        title: parsed.data.title,
        category: parsed.data.category,
      })
      .returning();

    return NextResponse.json({ item: serializeItem(created) }, { status: 201 });
  } catch (err) {
    return databaseErrorResponse(err);
  }
}
