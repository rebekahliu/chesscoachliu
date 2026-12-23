import { NextResponse } from "next/server";
import { classifyDatabaseError, isDatabaseConfigured } from "@/db";

export function databaseErrorResponse(err: unknown) {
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

export function dbUnconfiguredResponse() {
  return NextResponse.json(
    {
      code: "DB_UNCONFIGURED",
      error:
        "DATABASE_URL is not configured. Copy .env.example to .env.local or connect Neon in Vercel.",
    },
    { status: 503 }
  );
}

export function ensureDatabaseConfigured(): NextResponse | null {
  if (!isDatabaseConfigured()) {
    return dbUnconfiguredResponse();
  }
  return null;
}

export async function readJsonBody(
  request: Request
): Promise<{ ok: true; data: unknown } | { ok: false; response: NextResponse }> {
  try {
    const data = await request.json();
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 }
      ),
    };
  }
}

export function extractPgErrorCode(err: unknown): string | null {
  let current: unknown = err;
  for (let i = 0; i < 4 && current && typeof current === "object"; i++) {
    const record = current as { code?: unknown; cause?: unknown };
    if (typeof record.code === "string" && record.code.length > 0) {
      return record.code;
    }
    current = record.cause;
  }
  return null;
}
