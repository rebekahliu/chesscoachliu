import { metric } from "@vercel/functions";
import { and, desc, eq, inArray, isNotNull, or } from "drizzle-orm";
import { getDb } from "@/db";
import {
  ratings,
  standings,
  students,
  type RatingRow,
  type StandingRow,
} from "@/db/schema";
import { fetchChessComRapidRating } from "./chesscom-sync";
import type { RatingSyncResultDto, RatingSyncStudentResult } from "./types";
import {
  fetchUscfPlayerRatings,
  type ParsedUscfOfficialRating,
  type ParsedUscfRating,
} from "./uscf-sync";

const INTER_STUDENT_USCF_DELAY_MS = 400;
const INTER_STUDENT_CHESSCOM_DELAY_MS = 200;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sameRatingMeta(row: RatingRow, next: ParsedUscfRating): boolean {
  return (
    row.rating === next.rating &&
    Boolean(row.isProvisional) === next.isProvisional &&
    (row.provisionalGames ?? null) === next.provisionalGames
  );
}

export async function syncRatings(options?: {
  studentId?: number;
  executionId?: string;
  trigger?: "schedule" | "manual";
}): Promise<RatingSyncResultDto> {
  const startedAt = performance.now();
  const trigger = options?.trigger ?? "manual";
  const syncedAt = new Date().toISOString();

  const db = getDb();
  const query =
    options?.studentId !== undefined
      ? db
          .select({
            id: students.id,
            name: students.name,
            isActive: students.isActive,
            uscfId: students.uscfId,
            chessComId: students.chessComId,
          })
          .from(students)
          .where(eq(students.id, options.studentId))
      : db
          .select({
            id: students.id,
            name: students.name,
            isActive: students.isActive,
            uscfId: students.uscfId,
            chessComId: students.chessComId,
          })
          .from(students)
          .where(
            or(
              isNotNull(students.uscfId),
              and(eq(students.isActive, true), isNotNull(students.chessComId))
            )
          );

  const candidateStudents = await query;
  const targetStudents = candidateStudents
    .map((s) => ({
      id: s.id,
      name: s.name,
      isActive: s.isActive,
      uscfId: s.uscfId?.trim() || null,
      chessComId: s.chessComId?.trim() || null,
    }))
    .filter((s) => s.uscfId !== null || (s.isActive && s.chessComId !== null));

  if (targetStudents.length === 0) {
    metric("ratings_sync.runs", 1, { trigger, outcome: "success" });
    metric(
      "ratings_sync.duration_ms",
      Math.round(performance.now() - startedAt),
      { trigger, outcome: "success" }
    );
    metric("ratings_sync.students_processed", 0, { trigger });
    metric("ratings_sync.ratings_written", 0, { trigger });
    metric("ratings_sync.provider_errors", 0, { trigger, provider: "uscf" });
    metric("ratings_sync.provider_errors", 0, {
      trigger,
      provider: "chesscom",
    });

    return {
      syncedAt,
      totalStudents: 0,
      succeeded: 0,
      failed: 0,
      inserted: 0,
      updated: 0,
      unchanged: 0,
      results: [],
    };
  }

  const targetIds = targetStudents.map((s) => s.id);
  const [existingRows, existingStandings] = await Promise.all([
    db
      .select()
      .from(ratings)
      .where(inArray(ratings.studentId, targetIds))
      .orderBy(desc(ratings.recordedAt), desc(ratings.id)),
    db
      .select()
      .from(standings)
      .where(inArray(standings.studentId, targetIds))
      .orderBy(desc(standings.datetime), desc(standings.id)),
  ]);

  const rowsByStudent = new Map<number, RatingRow[]>();
  for (const row of existingRows) {
    const list = rowsByStudent.get(row.studentId) ?? [];
    list.push(row);
    rowsByStudent.set(row.studentId, list);
  }

  const standingsByStudent = new Map<number, StandingRow[]>();
  for (const row of existingStandings) {
    const list = standingsByStudent.get(row.studentId) ?? [];
    list.push(row);
    standingsByStudent.set(row.studentId, list);
  }

  const results: RatingSyncStudentResult[] = [];
  let succeeded = 0;
  let failed = 0;
  let totalInserted = 0;
  let totalUpdated = 0;
  let totalStandingsInserted = 0;
  let totalStandingsUpdated = 0;
  let unchanged = 0;
  let uscfErrorCount = 0;
  let chessComErrorCount = 0;

  for (let i = 0; i < targetStudents.length; i++) {
    const student = targetStudents[i];
    if (i > 0) {
      const prevHadUscf = Boolean(targetStudents[i - 1]?.uscfId);
      await sleep(
        prevHadUscf ? INTER_STUDENT_USCF_DELAY_MS : INTER_STUDENT_CHESSCOM_DELAY_MS
      );
    }

    const studentRows = rowsByStudent.get(student.id) ?? [];
    const studentStandings = [...(standingsByStudent.get(student.id) ?? [])];
    const now = new Date();
    let insertedCount = 0;
    let updatedCount = 0;
    let standingsInsertedCount = 0;
    let standingsUpdatedCount = 0;
    let currentRating: number | null = null;
    let officialRating: number | null = null;
    let officialSupplementDate: string | null = null;
    let upcomingOfficialRating: number | null = null;
    let upcomingSupplementDate: string | null = null;
    let chessComRapidRating: number | null = null;
    let uscfError: string | undefined;
    let chessComError: string | undefined;
    const studentSyncUpdate: Partial<typeof students.$inferInsert> = {};

    if (student.uscfId) {
      try {
        const fetched = await fetchUscfPlayerRatings(student.uscfId, {
          includeOfficialSupplements: student.isActive,
        });
        currentRating = fetched.current?.rating ?? null;
        officialRating = fetched.activeOfficial?.rating ?? null;
        officialSupplementDate = fetched.activeOfficial?.supplementDate ?? null;
        upcomingOfficialRating = fetched.upcomingOfficial?.rating ?? null;
        upcomingSupplementDate =
          fetched.upcomingOfficial?.supplementDate ?? null;

        // Current (live) USCF Regular rating: insert only when changed from latest row.
        if (fetched.current) {
          const latestCurrent = studentRows.find((r) => r.source === "USCF");
          if (
            !latestCurrent ||
            !sameRatingMeta(latestCurrent, fetched.current)
          ) {
            await db.insert(ratings).values({
              studentId: student.id,
              source: "USCF",
              rating: fetched.current.rating,
              supplementDate: null,
              isProvisional: fetched.current.isProvisional,
              provisionalGames: fetched.current.provisionalGames,
              recordedAt: now,
            });
            insertedCount++;
          }
        }

        // Official monthly supplement ratings (active + pre-published upcoming).
        const officialSnapshots = [
          fetched.activeOfficial,
          fetched.upcomingOfficial,
        ].filter((item): item is ParsedUscfOfficialRating => item !== null);

        for (const official of officialSnapshots) {
          const existing = studentRows.find(
            (r) =>
              r.source === "USCF Official" &&
              r.supplementDate === official.supplementDate
          );
          if (!existing) {
            await db.insert(ratings).values({
              studentId: student.id,
              source: "USCF Official",
              rating: official.rating,
              supplementDate: official.supplementDate,
              isProvisional: official.isProvisional,
              provisionalGames: official.provisionalGames,
              recordedAt: now,
            });
            insertedCount++;
          } else if (!sameRatingMeta(existing, official)) {
            await db
              .update(ratings)
              .set({
                rating: official.rating,
                isProvisional: official.isProvisional,
                provisionalGames: official.provisionalGames,
                recordedAt: now,
              })
              .where(eq(ratings.id, existing.id));
            updatedCount++;
          }
        }

        // Official monthly Top-100 standings.
        for (const standing of fetched.standings) {
          const targetMonth = standing.reportDate.slice(0, 7);
          const targetDate = new Date(`${standing.reportDate}T12:00:00.000Z`);
          const existing = studentStandings.find(
            (row) =>
              row.type === standing.type &&
              row.datetime.toISOString().slice(0, 7) === targetMonth
          );

          if (!existing) {
            const [insertedRow] = await db
              .insert(standings)
              .values({
                studentId: student.id,
                type: standing.type,
                datetime: targetDate,
                ranking: standing.ranking,
              })
              .returning();
            studentStandings.push(insertedRow);
            standingsInsertedCount++;
            insertedCount++;
          } else if (existing.ranking !== standing.ranking) {
            const [updatedRow] = await db
              .update(standings)
              .set({
                ranking: standing.ranking,
                datetime: targetDate,
              })
              .where(eq(standings.id, existing.id))
              .returning();
            existing.ranking = updatedRow.ranking;
            existing.datetime = updatedRow.datetime;
            standingsUpdatedCount++;
            updatedCount++;
          }
        }

        studentSyncUpdate.uscfSyncedAt = now;
        studentSyncUpdate.uscfSyncError = null;
      } catch (err) {
        uscfErrorCount++;
        uscfError =
          err instanceof Error ? err.message : "Failed to fetch USCF ratings.";
        studentSyncUpdate.uscfSyncError = uscfError;
        console.error(
          `[ratings-sync] provider=uscf trigger=${trigger} execution=${options?.executionId ?? "manual"} studentId=${student.id} uscfId=${student.uscfId}: ${uscfError}`
        );
      }
    }

    if (student.isActive && student.chessComId) {
      try {
        const fetched = await fetchChessComRapidRating(student.chessComId);
        chessComRapidRating = fetched.rapidRating;

        if (fetched.rapidRating !== null) {
          const latestChessCom = studentRows.find(
            (r) => r.source === "chess.com"
          );
          if (
            !latestChessCom ||
            latestChessCom.rating !== fetched.rapidRating
          ) {
            await db.insert(ratings).values({
              studentId: student.id,
              source: "chess.com",
              rating: fetched.rapidRating,
              supplementDate: null,
              isProvisional: null,
              provisionalGames: null,
              recordedAt: now,
            });
            insertedCount++;
          }
        }

        studentSyncUpdate.chessComSyncedAt = now;
        studentSyncUpdate.chessComSyncError = null;
      } catch (err) {
        chessComErrorCount++;
        chessComError =
          err instanceof Error
            ? err.message
            : "Failed to fetch chess.com Rapid rating.";
        studentSyncUpdate.chessComSyncError = chessComError;
        console.error(
          `[ratings-sync] provider=chesscom trigger=${trigger} execution=${options?.executionId ?? "manual"} studentId=${student.id} chessComId=${student.chessComId}: ${chessComError}`
        );
      }
    }

    if (Object.keys(studentSyncUpdate).length > 0) {
      await db
        .update(students)
        .set(studentSyncUpdate)
        .where(eq(students.id, student.id));
    }

    const attemptedCount =
      (student.uscfId ? 1 : 0) + (student.isActive && student.chessComId ? 1 : 0);
    const errorCount = (uscfError ? 1 : 0) + (chessComError ? 1 : 0);
    const errorParts: string[] = [];
    if (uscfError) errorParts.push(`USCF: ${uscfError}`);
    if (chessComError) errorParts.push(`chess.com: ${chessComError}`);
    const combinedError =
      errorParts.length > 0 ? errorParts.join("; ") : undefined;

    totalInserted += insertedCount;
    totalUpdated += updatedCount;
    totalStandingsInserted += standingsInsertedCount;
    totalStandingsUpdated += standingsUpdatedCount;

    let status: RatingSyncStudentResult["status"];
    if (errorCount === attemptedCount) {
      status = "error";
      failed++;
    } else if (errorCount > 0) {
      status = "partial";
      failed++;
    } else {
      status = insertedCount > 0 || updatedCount > 0 ? "updated" : "unchanged";
      succeeded++;
      if (insertedCount === 0 && updatedCount === 0) {
        unchanged++;
      }
    }

    results.push({
      studentId: student.id,
      studentName: student.name,
      uscfId: student.uscfId,
      chessComId: student.chessComId,
      status,
      currentRating,
      officialRating,
      officialSupplementDate,
      upcomingOfficialRating,
      upcomingSupplementDate,
      chessComRapidRating,
      inserted: insertedCount,
      updated: updatedCount,
      standingsInserted: standingsInsertedCount,
      standingsUpdated: standingsUpdatedCount,
      ...(uscfError ? { uscfError } : {}),
      ...(chessComError ? { chessComError } : {}),
      ...(combinedError ? { error: combinedError } : {}),
    });
  }

  const outcome =
    failed === 0 ? "success" : succeeded === 0 ? "error" : "partial";
  metric("ratings_sync.runs", 1, { trigger, outcome });
  metric(
    "ratings_sync.duration_ms",
    Math.round(performance.now() - startedAt),
    { trigger, outcome }
  );
  metric("ratings_sync.students_processed", targetStudents.length, { trigger });
  metric("ratings_sync.ratings_written", totalInserted + totalUpdated, {
    trigger,
  });
  metric("ratings_sync.provider_errors", uscfErrorCount, {
    trigger,
    provider: "uscf",
  });
  metric("ratings_sync.provider_errors", chessComErrorCount, {
    trigger,
    provider: "chesscom",
  });

  return {
    syncedAt,
    totalStudents: targetStudents.length,
    succeeded,
    failed,
    inserted: totalInserted,
    updated: totalUpdated,
    unchanged,
    standingsInserted: totalStandingsInserted,
    standingsUpdated: totalStandingsUpdated,
    results,
  };
}
