import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { config } from "dotenv";
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { parseRankSheetRows, type ParsedStudentRecord } from "../lib/sheet-import";
import * as schema from "./schema";

config({ path: [".env.local", ".env"], quiet: true });

interface CliOptions {
  filePath: string | null;
  apply: boolean;
  clearFirst: boolean;
  upsert: boolean;
  syncRatings: boolean;
}

function parseCliArgs(argv: string[]): CliOptions {
  let filePath: string | null = null;
  let apply = false;
  let dryRun = false;
  let clearFirst = false;
  let upsert = false;
  let syncRatings = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--file") {
      filePath = argv[i + 1] ?? null;
      i++;
    } else if (arg.startsWith("--file=")) {
      filePath = arg.slice("--file=".length) || null;
    } else if (arg === "--apply") {
      apply = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--clear-first") {
      clearFirst = true;
    } else if (arg === "--upsert") {
      upsert = true;
    } else if (arg === "--sync-ratings") {
      syncRatings = true;
    }
  }

  return {
    filePath,
    apply: apply && !dryRun,
    clearFirst,
    upsert,
    syncRatings,
  };
}

async function truncateAll(db: NodePgDatabase<typeof schema>) {
  await db.execute(
    sql`TRUNCATE TABLE enrollment_overrides, schedule_overrides, availability_overrides, availability_rules, class_schedules, session_students, sessions, payments, household_payers, incoming_payments, standings, ratings, student_classes, students, households, classes RESTART IDENTITY CASCADE`
  );
}

interface ExistingStudentKeyRow {
  id: number;
  name: string;
  gender: string | null;
  uscfId: string | null;
  chessComId: string | null;
  startDate: string | null;
  birthday: string | null;
}

function makeNameBirthdayKey(name: string, birthday: string | null): string {
  return `${name.trim().toLowerCase()}|${birthday ?? ""}`;
}

function registerStudent(
  row: ExistingStudentKeyRow,
  byUscfId: Map<string, ExistingStudentKeyRow>,
  byChessComId: Map<string, ExistingStudentKeyRow>,
  byNameBirthday: Map<string, ExistingStudentKeyRow>
) {
  if (row.uscfId) {
    byUscfId.set(row.uscfId.trim(), row);
  }
  if (row.chessComId) {
    byChessComId.set(row.chessComId.trim().toLowerCase(), row);
  }
  byNameBirthday.set(makeNameBirthdayKey(row.name, row.birthday), row);
}

function findMatchingStudent(
  record: ParsedStudentRecord,
  byUscfId: Map<string, ExistingStudentKeyRow>,
  byChessComId: Map<string, ExistingStudentKeyRow>,
  byNameBirthday: Map<string, ExistingStudentKeyRow>
): ExistingStudentKeyRow | null {
  if (record.uscfId) {
    const match = byUscfId.get(record.uscfId.trim());
    if (match) return match;
  }
  if (record.chessComId) {
    const match = byChessComId.get(record.chessComId.trim().toLowerCase());
    if (match) return match;
  }
  return (
    byNameBirthday.get(makeNameBirthdayKey(record.name, record.birthday)) ??
    null
  );
}

async function main() {
  const options = parseCliArgs(process.argv.slice(2));
  if (!options.filePath) {
    console.error(
      "Usage: npm run db:import-students -- --file <path-to-rank-json> [--dry-run] [--apply] [--clear-first] [--upsert] [--sync-ratings]"
    );
    process.exit(1);
  }

  const resolvedPath = resolve(options.filePath);
  const rawText = readFileSync(resolvedPath, "utf8").replace(/^\uFEFF/, "");
  const parsedJson: unknown = JSON.parse(rawText);

  if (!Array.isArray(parsedJson) || !parsedJson.every(Array.isArray)) {
    console.error(
      `Expected a JSON 2D array (rows) in ${resolvedPath}. Export with "gsheets readonly read ... --json".`
    );
    process.exit(1);
  }

  const { records, warnings, errors, stoppedAtEndRow } = parseRankSheetRows(
    parsedJson as unknown[][]
  );

  const femaleCount = records.filter((r) => r.gender === "female").length;
  const maleCount = records.filter((r) => r.gender === "male").length;
  const withUscf = records.filter((r) => r.uscfId !== null).length;
  const withChessCom = records.filter((r) => r.chessComId !== null).length;
  const withStartDate = records.filter((r) => r.startDate !== null).length;
  const withBirthday = records.filter((r) => r.birthday !== null).length;

  console.log("Parsed Rank sheet snapshot:");
  console.log(`  file: ${resolvedPath}`);
  console.log(`  mode: ${options.apply ? "APPLY" : "DRY-RUN"}`);
  console.log(`  stoppedAtEndRow: ${stoppedAtEndRow ?? "none"}`);
  console.log(`  totalRecords: ${records.length}`);
  console.log(`  female: ${femaleCount}`);
  console.log(`  male: ${maleCount}`);
  console.log(`  withUscfId: ${withUscf}`);
  console.log(`  withChessComId: ${withChessCom}`);
  console.log(`  withStartDate: ${withStartDate}`);
  console.log(`  withBirthday: ${withBirthday}`);
  console.log(`  warnings: ${warnings.length}`);
  console.log(`  errors: ${errors.length}`);

  if (warnings.length > 0) {
    console.log("\nWarnings:");
    for (const warning of warnings) {
      console.log(
        `  R${warning.rowNumber} [${warning.field}]: ${warning.message}`
      );
    }
  }

  if (errors.length > 0) {
    console.error("\nErrors:");
    for (const error of errors) {
      console.error(
        `  R${error.rowNumber} [${error.field}] (${JSON.stringify(error.raw)}): ${error.message}`
      );
    }
    process.exit(1);
  }

  if (!options.apply) {
    console.log("\nPreview of parsed students:");
    for (const r of records) {
      console.log(
        `  R${String(r.rowNumber).padStart(2, "0")}: ${r.name} | gender=${r.gender} | uscf=${r.uscfId ?? "-"} | cc=${r.chessComId ?? "-"} | start=${r.startDate ?? "-"} | bday=${r.birthday ?? "-"} | classes=[${r.classCodes.join(",")}]`
      );
    }
    console.log("\nDry-run complete. Re-run with --apply to write to PostgreSQL.");
    return;
  }

  const connectionString =
    process.env.DATABASE_URL_UNPOOLED?.trim() || process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    console.error("Missing DATABASE_URL_UNPOOLED or DATABASE_URL.");
    process.exit(1);
  }

  const pool = new Pool({ connectionString, max: 2 });
  const db = drizzle(pool, { schema });

  try {
    const summary = await db.transaction(async (tx) => {
      if (options.clearFirst) {
        await truncateAll(tx);
      }

      const existingRows = await tx
        .select({
          id: schema.students.id,
          name: schema.students.name,
          gender: schema.students.gender,
          uscfId: schema.students.uscfId,
          chessComId: schema.students.chessComId,
          startDate: schema.students.startDate,
          birthday: schema.students.birthday,
        })
        .from(schema.students);

      const byUscfId = new Map<string, ExistingStudentKeyRow>();
      const byChessComId = new Map<string, ExistingStudentKeyRow>();
      const byNameBirthday = new Map<string, ExistingStudentKeyRow>();
      for (const row of existingRows) {
        registerStudent(row, byUscfId, byChessComId, byNameBirthday);
      }

      let inserted = 0;
      let updated = 0;
      let skipped = 0;

      for (const record of records) {
        const match = findMatchingStudent(
          record,
          byUscfId,
          byChessComId,
          byNameBirthday
        );

        if (match) {
          if (options.upsert) {
            const [updatedRow] = await tx
              .update(schema.students)
              .set({
                name: record.name,
                gender: record.gender,
                uscfId: record.uscfId,
                chessComId: record.chessComId,
                startDate: record.startDate,
                birthday: record.birthday,
              })
              .where(eq(schema.students.id, match.id))
              .returning({
                id: schema.students.id,
                name: schema.students.name,
                gender: schema.students.gender,
                uscfId: schema.students.uscfId,
                chessComId: schema.students.chessComId,
                startDate: schema.students.startDate,
                birthday: schema.students.birthday,
              });
            registerStudent(updatedRow, byUscfId, byChessComId, byNameBirthday);
            updated++;
          } else {
            skipped++;
          }
          continue;
        }

        const [insertedRow] = await tx
          .insert(schema.students)
          .values({
            name: record.name,
            gender: record.gender,
            uscfId: record.uscfId,
            chessComId: record.chessComId,
            startDate: record.startDate,
            birthday: record.birthday,
          })
          .returning({
            id: schema.students.id,
            name: schema.students.name,
            gender: schema.students.gender,
            uscfId: schema.students.uscfId,
            chessComId: schema.students.chessComId,
            startDate: schema.students.startDate,
            birthday: schema.students.birthday,
          });
        registerStudent(insertedRow, byUscfId, byChessComId, byNameBirthday);
        inserted++;
      }

      return { inserted, updated, skipped };
    });

    console.log("\nImport committed:");
    console.log(`  clearedFirst: ${options.clearFirst}`);
    console.log(`  inserted: ${summary.inserted}`);
    console.log(`  updated: ${summary.updated}`);
    console.log(`  skipped: ${summary.skipped}`);
  } finally {
    await pool.end();
  }

  if (options.syncRatings) {
    console.log("\nStarting live ratings sync (USCF + chess.com)...");
    try {
      const { syncRatings } = await import("../lib/ratings-sync");
      const syncResult = await syncRatings({ trigger: "manual" });

      console.log("\nRatings sync complete:");
      console.log(`  syncedAt: ${syncResult.syncedAt}`);
      console.log(`  totalStudents: ${syncResult.totalStudents}`);
      console.log(`  succeeded: ${syncResult.succeeded}`);
      console.log(`  failed: ${syncResult.failed}`);
      console.log(`  inserted: ${syncResult.inserted}`);
      console.log(`  updated: ${syncResult.updated}`);
      console.log(`  unchanged: ${syncResult.unchanged}`);

      const problemRows = syncResult.results.filter(
        (r) => r.status === "error" || r.status === "partial"
      );
      if (problemRows.length > 0) {
        console.log("\nRatings sync warnings/errors:");
        for (const r of problemRows) {
          console.log(
            `  #${r.studentId} ${r.studentName} (status=${r.status}, uscf=${r.uscfId ?? "-"}, cc=${r.chessComId ?? "-"}): ${r.error ?? "Unknown error"}`
          );
        }
      }
    } finally {
      const globalForDb = globalThis as unknown as {
        __chesscoachliuPool?: Pool;
      };
      if (globalForDb.__chesscoachliuPool) {
        await globalForDb.__chesscoachliuPool.end();
      }
    }
  }
}

main().catch((err) => {
  console.error("Student import failed:", err);
  process.exit(1);
});
