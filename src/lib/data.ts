import { desc, sql } from "drizzle-orm";
import {
  classifyDatabaseError,
  getDb,
  isDatabaseConfigured,
} from "@/db";
import { items, type Item } from "@/db/schema";
import type { HealthPayload, ItemDTO } from "./types";

export function serializeItem(row: Item): ItemDTO {
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    completed: row.completed,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function formatPostgresVersion(rawVersion: unknown): string | undefined {
  if (typeof rawVersion !== "string" || !rawVersion.trim()) {
    return undefined;
  }
  const match = rawVersion.match(/PostgreSQL\s+[\d.]+/i);
  if (match) {
    return match[0];
  }
  return rawVersion.split(",")[0]?.trim();
}

export async function checkDatabaseHealth(): Promise<HealthPayload> {
  const timestamp = new Date().toISOString();

  if (!isDatabaseConfigured()) {
    return {
      app: "ok",
      database: {
        status: "unconfigured",
        itemsTableReady: false,
        message:
          "DATABASE_URL is not configured. Copy .env.example to .env.local or connect Neon in Vercel.",
      },
      timestamp,
    };
  }

  const startedAt = performance.now();

  try {
    const db = getDb();
    const result = await db.execute<{
      version: string;
      items_table_ready: boolean;
    }>(
      sql`SELECT version() AS version, to_regclass('public.items') IS NOT NULL AS items_table_ready`
    );

    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    const row = result.rows[0];
    const itemsTableReady = Boolean(row?.items_table_ready);
    const postgresVersion = formatPostgresVersion(row?.version);

    if (!itemsTableReady) {
      return {
        app: "ok",
        database: {
          status: "needs_migration",
          latencyMs,
          postgresVersion,
          itemsTableReady: false,
          message:
            "Connected to PostgreSQL, but the starter `items` table is missing. Run `npm run db:migrate`.",
        },
        timestamp,
      };
    }

    return {
      app: "ok",
      database: {
        status: "connected",
        latencyMs,
        postgresVersion,
        itemsTableReady: true,
        message: "Connected to PostgreSQL and starter schema is ready.",
      },
      timestamp,
    };
  } catch (err) {
    const classified = classifyDatabaseError(err);
    return {
      app: "ok",
      database: {
        status:
          classified.code === "DB_NEEDS_MIGRATION"
            ? "needs_migration"
            : "error",
        itemsTableReady: false,
        message: classified.message,
      },
      timestamp,
    };
  }
}

export async function listItems(): Promise<ItemDTO[]> {
  const db = getDb();
  const rows = await db
    .select()
    .from(items)
    .orderBy(desc(items.createdAt), desc(items.id));
  return rows.map(serializeItem);
}
