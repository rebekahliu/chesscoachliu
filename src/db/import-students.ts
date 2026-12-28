import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { config, parse } from "dotenv";
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { parseRankSheetRows, type ParsedStudentRecord } from "../lib/sheet-import";
import * as schema from "./schema";

const DEFAULT_INACTIVE_RANGE = { startRow: 200, endRow: 980 };

interface CliOptions {
  filePath: string | null;
  apply: boolean;
  clearFirst: boolean;
  upsert: boolean;
  syncRatings: boolean;
  prodDb: boolean;
  includeActive: boolean;
  inactiveRowRange: { startRow: number; endRow: number } | null;
  backfillStartingRating: boolean;
}

function parseRowRange(raw: string): { startRow: number; endRow: number } {
  const match = raw.trim().match(/^(\d+)-(\d+)$/);
  if (!match) {
    throw new Error(
      `Invalid --inactive-range "${raw}". Expected "<start>-<end>" (e.g. 200-980).`
    );
  }
  const startRow = Number(match[1]);
  const endRow = Number(match[2]);
  if (
    !Number.isInteger(startRow) ||
    !Number.isInteger(endRow) ||
    startRow < 2 ||
    endRow < startRow
  ) {
    throw new Error(
      `Invalid --inactive-range "${raw}". Start must be >= 2 and end must be >= start.`
    );
  }
  return { startRow, endRow };
}

function parseCliArgs(argv: string[]): CliOptions {
  let filePath: string | null = null;
  let apply = false;
  let dryRun = false;
  let clearFirst = false;
  let upsert = false;
  let syncRatings = false;
  let prodDb = false;
  let includeInactive = false;
  let inactiveRowRange: { startRow: number; endRow: number } | null = null;
  let activeOnly = false;
  let inactiveOnly = false;
  let backfillStartingRating = false;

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
    } else if (arg === "--prod-db") {
      prodDb = true;
    } else if (arg === "--include-inactive") {
      includeInactive = true;
    } else if (arg === "--inactive-range") {
      inactiveRowRange = parseRowRange(argv[i + 1] ?? "");
      includeInactive = true;
      i++;
    } else if (arg.startsWith("--inactive-range=")) {
      inactiveRowRange = parseRowRange(arg.slice("--inactive-range=".length));
      includeInactive = true;
    } else if (arg === "--active-only") {
      activeOnly = true;
    } else if (arg === "--inactive-only") {
      inactiveOnly = true;
    } else if (arg === "--backfill-starting-rating") {
      backfillStartingRating = true;
    }
  }

  if (activeOnly && inactiveOnly) {
    throw new Error("Cannot pass both --active-only and --inactive-only.");
  }

  const finalIncludeActive = !inactiveOnly;
  const finalInactiveRange = activeOnly
    ? null
    : inactiveOnly
      ? (inactiveRowRange ?? DEFAULT_INACTIVE_RANGE)
      : includeInactive
        ? (inactiveRowRange ?? DEFAULT_INACTIVE_RANGE)
        : null;

  return {
    filePath,
    apply: apply && !dryRun,
    clearFirst,
    upsert,
    syncRatings,
    prodDb,
    includeActive: finalIncludeActive,
    inactiveRowRange: finalInactiveRange,
    backfillStartingRating,
  };
}

function loadDatabaseEnv(prodDb: boolean): string | null {
  if (prodDb) {
    const prodEnvPath = resolve(process.cwd(), ".env.prod.local");
    if (!existsSync(prodEnvPath)) {
      console.error(
        [
          "",
          "Missing .env.prod.local — cannot run student import against the production database.",
          "",
          "Create .env.prod.local in the project root with your production DATABASE_URL (and optionally DATABASE_URL_UNPOOLED), e.g.:",
          '  DATABASE_URL="postgresql://..."',
          "",
          "Copy the connection string from your Neon dashboard",
          "(or Vercel -> Storage -> neon-lime-ball -> Open in Neon -> Connection string).",
          "Important: name the file .env.prod.local (NOT .env.production.local).",
          "",
        ].join("\n")
      );
      process.exit(1);
    }

    const parsed = parse(readFileSync(prodEnvPath, "utf8"));
    const connectionString =
      parsed.DATABASE_URL_UNPOOLED?.trim() ||
      parsed.DATABASE_URL?.trim() ||
      null;
    if (!connectionString) {
      console.error(
        "Error: .env.prod.local was found, but DATABASE_URL_UNPOOLED and DATABASE_URL are missing or empty."
      );
      process.exit(1);
    }

    Object.assign(process.env, parsed);

    let dbHost = "";
    try {
      dbHost = new URL(connectionString).hostname;
    } catch {
      // Omit hostname if URL cannot be parsed.
    }

    console.warn(
      [
        "",
        "============================================================",
        "WARNING: STUDENT IMPORT CONNECTED TO PRODUCTION DATABASE",
        `Source: .env.prod.local${dbHost ? ` (${dbHost})` : ""}`,
        "Any --apply writes will affect LIVE production data.",
        "============================================================",
        "",
      ].join("\n")
    );

    return connectionString;
  }

  config({ path: [".env.local", ".env"], quiet: true });
  return (
    process.env.DATABASE_URL_UNPOOLED?.trim() ||
    process.env.DATABASE_URL?.trim() ||
    null
  );
}

async function truncateAll(db: NodePgDatabase<typeof schema>) {
  await db.execute(
    sql`TRUNCATE TABLE enrollment_overrides, schedule_overrides, availability_overrides, availability_rules, class_schedules, session_students, sessions, payments, household_payers, incoming_payments, standings, ratings, student_classes, students, households, classes RESTART IDENTITY CASCADE`
  );
}

interface ExistingStudentKeyRow {
  id: number;
  name: string;
  isActive: boolean;
  gender: string | null;
  uscfId: string | null;
  chessComId: string | null;
  startDate: string | null;
  startingRating: number | null;
  birthday: string | null;
  grade: string | null;
  city: string | null;
}

function makeNameBirthdayKey(name: string, birthday: string | null): string {
  return `${name.trim().toLowerCase()}|${birthday ?? ""}`;
}

function hasConflictingUscfId(
  recordUscf: string | null,
  existingUscf: string | null
): boolean {
  return Boolean(
    recordUscf && existingUscf && recordUscf.trim() !== existingUscf.trim()
  );
}

function registerStudent(
  row: ExistingStudentKeyRow,
  byUscfId: Map<string, ExistingStudentKeyRow>,
  byChessComId: Map<string, ExistingStudentKeyRow>,
  byNameBirthday: Map<string, ExistingStudentKeyRow>,
  byName: Map<string, ExistingStudentKeyRow[]>
) {
  if (row.uscfId) {
    byUscfId.set(row.uscfId.trim(), row);
  }
  if (row.chessComId) {
    byChessComId.set(row.chessComId.trim().toLowerCase(), row);
  }
  byNameBirthday.set(makeNameBirthdayKey(row.name, row.birthday), row);

  const nameKey = row.name.trim().toLowerCase();
  const list = byName.get(nameKey) ?? [];
  const existingIdx = list.findIndex((item) => item.id === row.id);
  if (existingIdx >= 0) {
    list[existingIdx] = row;
  } else {
    list.push(row);
  }
  byName.set(nameKey, list);
}

function findMatchingStudent(
  record: ParsedStudentRecord,
  byUscfId: Map<string, ExistingStudentKeyRow>,
  byChessComId: Map<string, ExistingStudentKeyRow>,
  byNameBirthday: Map<string, ExistingStudentKeyRow>,
  byName: Map<string, ExistingStudentKeyRow[]>
): ExistingStudentKeyRow | null {
  if (record.uscfId) {
    const match = byUscfId.get(record.uscfId.trim());
    if (match) return match;
  }

  if (record.chessComId) {
    const match = byChessComId.get(record.chessComId.trim().toLowerCase());
    if (
      match &&
      (record.isActive || !hasConflictingUscfId(record.uscfId, match.uscfId))
    ) {
      return match;
    }
  }

  if (record.birthday) {
    const match = byNameBirthday.get(
      makeNameBirthdayKey(record.name, record.birthday)
    );
    if (match && !hasConflictingUscfId(record.uscfId, match.uscfId)) {
      return match;
    }
  }

  const sameNameRows = byName.get(record.name.trim().toLowerCase()) ?? [];
  const compatible = sameNameRows.filter((row) => {
    if (hasConflictingUscfId(record.uscfId, row.uscfId)) return false;
    if (record.birthday !== null && row.birthday !== null) {
      return record.birthday === row.birthday;
    }
    return true;
  });
  if (compatible.length === 1) {
    return compatible[0];
  }

  return null;
}

function resolveCanonicalCity(
  rawCity: string | null,
  canonicalCities: Map<string, string>
): string | null {
  if (!rawCity) return null;
  const key = rawCity.trim().toLowerCase();
  if (!key) return null;
  const existing = canonicalCities.get(key);
  if (existing) return existing;
  canonicalCities.set(key, rawCity.trim());
  return rawCity.trim();
}

async function main() {
  const options = parseCliArgs(process.argv.slice(2));
  if (!options.filePath) {
    console.error(
      "Usage: npm run db:import-students -- --file <path-to-rank-json> [--include-inactive] [--inactive-range 200-980] [--active-only|--inactive-only] [--backfill-starting-rating] [--upsert] [--clear-first] [--prod-db] [--sync-ratings] [--dry-run|--apply]"
    );
    process.exit(1);
  }

  const connectionString = options.apply ? loadDatabaseEnv(options.prodDb) : null;

  const resolvedPath = resolve(options.filePath);
  const rawText = readFileSync(resolvedPath, "utf8").replace(/^\uFEFF/, "");
  const parsedJson: unknown = JSON.parse(rawText);

  if (!Array.isArray(parsedJson) || !parsedJson.every(Array.isArray)) {
    console.error(
      `Expected a JSON 2D array (rows) in ${resolvedPath}. Export with "gsheets readonly read ... --json".`
    );
    process.exit(1);
  }

  const {
    records,
    warnings,
    errors,
    stoppedAtEndRow,
    deduplicatedInactiveCount,
    skippedActiveOverlapCount,
  } = parseRankSheetRows(parsedJson as unknown[][], {
    includeActive: options.includeActive,
    inactiveRowRange: options.inactiveRowRange,
  });

  const activeCount = records.filter((r) => r.isActive).length;
  const inactiveCount = records.filter((r) => !r.isActive).length;
  const femaleCount = records.filter((r) => r.gender === "female").length;
  const maleCount = records.filter((r) => r.gender === "male").length;
  const withUscf = records.filter((r) => r.uscfId !== null).length;
  const withChessCom = records.filter((r) => r.chessComId !== null).length;
  const withStartDate = records.filter((r) => r.startDate !== null).length;
  const withStartingRatingActive = records.filter(
    (r) => r.isActive && r.startingRating !== null
  ).length;
  const withStartingRatingInactive = records.filter(
    (r) => !r.isActive && r.startingRating !== null
  ).length;
  const withBirthday = records.filter((r) => r.birthday !== null).length;
  const withGrade = records.filter((r) => r.grade !== null).length;
  const withCity = records.filter((r) => r.city !== null).length;

  console.log("Parsed Rank sheet snapshot:");
  console.log(`  file: ${resolvedPath}`);
  console.log(`  mode: ${options.apply ? "APPLY" : "DRY-RUN"}`);
  console.log(`  includeActive: ${options.includeActive}`);
  console.log(
    `  inactiveRowRange: ${
      options.inactiveRowRange
        ? `${options.inactiveRowRange.startRow}-${options.inactiveRowRange.endRow}`
        : "none"
    }`
  );
  console.log(`  backfillStartingRating: ${options.backfillStartingRating}`);
  console.log(`  upsert: ${options.upsert}`);
  console.log(`  stoppedAtEndRow: ${stoppedAtEndRow ?? "none"}`);
  console.log(`  totalRecords: ${records.length}`);
  console.log(`  active: ${activeCount}`);
  console.log(`  inactive: ${inactiveCount}`);
  console.log(`  deduplicatedInactiveCount: ${deduplicatedInactiveCount}`);
  console.log(`  skippedActiveOverlapCount: ${skippedActiveOverlapCount}`);
  console.log(`  female: ${femaleCount}`);
  console.log(`  male: ${maleCount}`);
  console.log(`  withUscfId: ${withUscf}`);
  console.log(`  withChessComId: ${withChessCom}`);
  console.log(`  withStartDate: ${withStartDate}`);
  console.log(
    `  withStartingRating: ${withStartingRatingActive + withStartingRatingInactive} (active=${withStartingRatingActive}, inactive=${withStartingRatingInactive})`
  );
  console.log(`  withBirthday: ${withBirthday}`);
  console.log(`  withGrade: ${withGrade}`);
  console.log(`  withCity: ${withCity}`);
  console.log(`  warnings: ${warnings.length}`);
  console.log(`  errors: ${errors.length}`);

  if (warnings.length > 0) {
    console.log("\nWarnings:");
    const maxWarningsToPrint = 40;
    for (const warning of warnings.slice(0, maxWarningsToPrint)) {
      console.log(
        `  R${warning.rowNumber} [${warning.field}]: ${warning.message}`
      );
    }
    if (warnings.length > maxWarningsToPrint) {
      console.log(`  ... and ${warnings.length - maxWarningsToPrint} more warnings.`);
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
    console.log("\nPreview of parsed students (first 25 active, first 25 inactive):");
    const previewActive = records.filter((r) => r.isActive).slice(0, 25);
    const previewInactive = records.filter((r) => !r.isActive).slice(0, 25);
    for (const r of [...previewActive, ...previewInactive]) {
      console.log(
        `  R${String(r.rowNumber).padStart(3, "0")} [${r.isActive ? "ACT" : "INA"}]: ${r.name} | gender=${r.gender} | uscf=${r.uscfId ?? "-"} | startRating=${r.startingRating ?? "-"} | start=${r.startDate ?? "-"} | bday=${r.birthday ?? "-"} | grade=${r.grade ?? "-"} | city=${r.city ?? "-"}`
      );
    }
    console.log("\nDry-run complete. Re-run with --apply to write to PostgreSQL.");
    return;
  }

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
          isActive: schema.students.isActive,
          gender: schema.students.gender,
          uscfId: schema.students.uscfId,
          chessComId: schema.students.chessComId,
          startDate: schema.students.startDate,
          startingRating: schema.students.startingRating,
          birthday: schema.students.birthday,
          grade: schema.students.grade,
          city: schema.students.city,
        })
        .from(schema.students);

      const byUscfId = new Map<string, ExistingStudentKeyRow>();
      const byChessComId = new Map<string, ExistingStudentKeyRow>();
      const byNameBirthday = new Map<string, ExistingStudentKeyRow>();
      const byName = new Map<string, ExistingStudentKeyRow[]>();
      const canonicalCities = new Map<string, string>();
      for (const row of existingRows) {
        registerStudent(row, byUscfId, byChessComId, byNameBirthday, byName);
        if (row.city) {
          const cityKey = row.city.trim().toLowerCase();
          if (cityKey && !canonicalCities.has(cityKey)) {
            canonicalCities.set(cityKey, row.city.trim());
          }
        }
      }

      let insertedActive = 0;
      let insertedInactive = 0;
      let updated = 0;
      let backfilledStartingRating = 0;
      let skipped = 0;

      for (const record of records) {
        const canonicalCity = resolveCanonicalCity(record.city, canonicalCities);
        const match = findMatchingStudent(
          record,
          byUscfId,
          byChessComId,
          byNameBirthday,
          byName
        );

        if (match) {
          if (options.upsert) {
            const nextIsActive = match.isActive || record.isActive;
            const [updatedRow] = await tx
              .update(schema.students)
              .set({
                name: record.name,
                isActive: nextIsActive,
                gender: record.gender,
                uscfId: record.uscfId,
                chessComId: record.chessComId,
                startDate: record.startDate,
                startingRating: record.startingRating ?? match.startingRating,
                birthday: record.birthday,
                grade: record.grade ?? match.grade,
                city: canonicalCity ?? match.city,
              })
              .where(eq(schema.students.id, match.id))
              .returning({
                id: schema.students.id,
                name: schema.students.name,
                isActive: schema.students.isActive,
                gender: schema.students.gender,
                uscfId: schema.students.uscfId,
                chessComId: schema.students.chessComId,
                startDate: schema.students.startDate,
                startingRating: schema.students.startingRating,
                birthday: schema.students.birthday,
                grade: schema.students.grade,
                city: schema.students.city,
              });
            registerStudent(
              updatedRow,
              byUscfId,
              byChessComId,
              byNameBirthday,
              byName
            );
            updated++;
          } else if (
            options.backfillStartingRating &&
            record.startingRating !== null &&
            match.startingRating !== record.startingRating
          ) {
            const [updatedRow] = await tx
              .update(schema.students)
              .set({
                startingRating: record.startingRating,
              })
              .where(eq(schema.students.id, match.id))
              .returning({
                id: schema.students.id,
                name: schema.students.name,
                isActive: schema.students.isActive,
                gender: schema.students.gender,
                uscfId: schema.students.uscfId,
                chessComId: schema.students.chessComId,
                startDate: schema.students.startDate,
                startingRating: schema.students.startingRating,
                birthday: schema.students.birthday,
                grade: schema.students.grade,
                city: schema.students.city,
              });
            registerStudent(
              updatedRow,
              byUscfId,
              byChessComId,
              byNameBirthday,
              byName
            );
            backfilledStartingRating++;
          } else {
            skipped++;
          }
          continue;
        }

        const [insertedRow] = await tx
          .insert(schema.students)
          .values({
            name: record.name,
            isActive: record.isActive,
            gender: record.gender,
            uscfId: record.uscfId,
            chessComId: record.chessComId,
            startDate: record.startDate,
            startingRating: record.startingRating,
            birthday: record.birthday,
            grade: record.grade,
            city: canonicalCity,
          })
          .returning({
            id: schema.students.id,
            name: schema.students.name,
            isActive: schema.students.isActive,
            gender: schema.students.gender,
            uscfId: schema.students.uscfId,
            chessComId: schema.students.chessComId,
            startDate: schema.students.startDate,
            startingRating: schema.students.startingRating,
            birthday: schema.students.birthday,
            grade: schema.students.grade,
            city: schema.students.city,
          });
        registerStudent(
          insertedRow,
          byUscfId,
          byChessComId,
          byNameBirthday,
          byName
        );
        if (record.isActive) {
          insertedActive++;
        } else {
          insertedInactive++;
        }
      }

      return {
        insertedActive,
        insertedInactive,
        updated,
        backfilledStartingRating,
        skipped,
      };
    });

    console.log("\nImport committed:");
    console.log(`  clearedFirst: ${options.clearFirst}`);
    console.log(`  insertedActive: ${summary.insertedActive}`);
    console.log(`  insertedInactive: ${summary.insertedInactive}`);
    console.log(`  updated: ${summary.updated}`);
    console.log(`  backfilledStartingRating: ${summary.backfilledStartingRating}`);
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
