import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

const globalForDb = globalThis as unknown as {
  __chesscoachliuPool?: Pool;
};

export type DatabaseErrorCode =
  | "DB_UNCONFIGURED"
  | "DB_NEEDS_MIGRATION"
  | "DB_UNREACHABLE"
  | "DB_ERROR";

export interface ClassifiedDatabaseError {
  code: DatabaseErrorCode;
  message: string;
}

export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim());
}

function getPool(): Pool {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error("DATABASE_URL is not configured.");
  }

  if (globalForDb.__chesscoachliuPool) {
    return globalForDb.__chesscoachliuPool;
  }

  const pool = new Pool({
    connectionString,
    max: 5,
    idleTimeoutMillis: 20_000,
    connectionTimeoutMillis: 10_000,
  });

  pool.on("error", (err) => {
    console.error("Postgres pool error:", err.message);
  });

  globalForDb.__chesscoachliuPool = pool;

  return pool;
}

export function getDb(): NodePgDatabase<typeof schema> {
  return drizzle(getPool(), { schema });
}

function extractErrorCodes(err: unknown): Set<string> {
  const codes = new Set<string>();
  let current: unknown = err;

  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    const record = current as { code?: unknown; cause?: unknown };
    if (typeof record.code === "string" && record.code.length > 0) {
      codes.add(record.code);
    }
    current = record.cause;
  }

  return codes;
}

export function classifyDatabaseError(err: unknown): ClassifiedDatabaseError {
  if (!isDatabaseConfigured()) {
    return {
      code: "DB_UNCONFIGURED",
      message:
        "DATABASE_URL is not configured yet. Copy .env.example to .env.local or connect Neon in Vercel.",
    };
  }

  const codes = extractErrorCodes(err);

  if (codes.has("42P01")) {
    return {
      code: "DB_NEEDS_MIGRATION",
      message:
        "Connected to PostgreSQL, but tables are not created yet. Run `npm run db:migrate` to apply migrations.",
    };
  }

  if (
    codes.has("ECONNREFUSED") ||
    codes.has("ENOTFOUND") ||
    codes.has("ETIMEDOUT") ||
    codes.has("ECONNRESET")
  ) {
    return {
      code: "DB_UNREACHABLE",
      message:
        "Could not reach PostgreSQL. Check DATABASE_URL and ensure your database is running.",
    };
  }

  return {
    code: "DB_ERROR",
    message: "Database query failed.",
  };
}
