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
import { compareStudentsForSync } from "./format";
import { getCurrentPacificTime } from "./pacific-time";
import type {
  RatingSnapshotDto,
  RatingSyncResultDto,
  RatingSyncStudentResult,
  StandingDto,
  StudentSyncLivePatch,
} from "./types";
import {
  getUscfMonthlySchedule,
  resolveOfficialCycleToRecord,
  shouldFetchUscfOfficialSupplements,
  shouldFetchUscfStandings,
  type UscfOfficialFetchDecision,
  type UscfStandingsFetchDecision,
} from "./uscf-schedule";
import {
  createUscfRateLimitState,
  fetchLatestUscfTopReportDate,
  fetchUscfPlayerRatings,
  isUscfRateLimitError,
  type ParsedUscfOfficialRating,
  type ParsedUscfRating,
} from "./uscf-sync";

function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "AbortError" || err.name === "TimeoutError")
  );
}

function sameRatingMeta(row: RatingRow, next: ParsedUscfRating): boolean {
  return (
    row.rating === next.rating &&
    Boolean(row.isProvisional) === next.isProvisional &&
    (row.provisionalGames ?? null) === next.provisionalGames
  );
}

function toRatingSnapshot(
  r: RatingRow,
  delta: number | null
): RatingSnapshotDto {
  return {
    rating: r.rating,
    delta,
    isProvisional: r.isProvisional ?? null,
    provisionalGames: r.provisionalGames ?? null,
    supplementDate: r.supplementDate ?? null,
    recordedAt: r.recordedAt.toISOString(),
  };
}

export function buildStudentSyncLivePatch(params: {
  studentId: number;
  rows: RatingRow[];
  studentStandings: StandingRow[];
  todayIso: string;
  studentSyncUpdate: Partial<typeof students.$inferInsert>;
}): StudentSyncLivePatch {
  const { studentId, rows, studentStandings, todayIso, studentSyncUpdate } =
    params;

  const byRecordedDesc = (a: RatingRow, b: RatingRow) => {
    const timeCmp = b.recordedAt.getTime() - a.recordedAt.getTime();
    if (timeCmp !== 0) return timeCmp;
    return b.id - a.id;
  };

  const uscfLiveList = rows
    .filter((r) => r.source === "USCF")
    .sort(byRecordedDesc);
  const latestCurrent = uscfLiveList[0] ?? null;
  const prevCurrent = uscfLiveList[1] ?? null;
  const currentDelta =
    latestCurrent && prevCurrent
      ? latestCurrent.rating - prevCurrent.rating
      : null;

  const officialList = rows
    .filter(
      (r) =>
        r.source === "USCF Official" &&
        (r.supplementDate === null || r.supplementDate <= todayIso)
    )
    .sort((a, b) => {
      const suppCmp = (b.supplementDate ?? "").localeCompare(
        a.supplementDate ?? ""
      );
      if (suppCmp !== 0) return suppCmp;
      return byRecordedDesc(a, b);
    });
  const latestOfficial = officialList[0] ?? null;
  const prevOfficial = officialList[1] ?? null;
  const officialDelta =
    latestOfficial && prevOfficial
      ? latestOfficial.rating - prevOfficial.rating
      : null;

  let upcomingOfficial: RatingRow | null = null;
  for (const r of rows) {
    if (
      r.source === "USCF Official" &&
      r.supplementDate !== null &&
      r.supplementDate > todayIso
    ) {
      if (
        !upcomingOfficial ||
        (upcomingOfficial.supplementDate !== null &&
          r.supplementDate < upcomingOfficial.supplementDate)
      ) {
        upcomingOfficial = r;
      }
    }
  }
  const upcomingDelta =
    upcomingOfficial && latestOfficial
      ? upcomingOfficial.rating - latestOfficial.rating
      : null;

  const chessComList = rows
    .filter((r) => r.source === "chess.com")
    .sort(byRecordedDesc);
  const latestChessCom = chessComList[0] ?? null;
  const prevChessCom = chessComList[1] ?? null;
  const chessComDelta =
    latestChessCom && prevChessCom
      ? latestChessCom.rating - prevChessCom.rating
      : null;

  let latestStanding: StandingDto | null = null;
  if (studentStandings.length > 0) {
    const sortedStandings = [...studentStandings].sort((a, b) => {
      const timeCmp = b.datetime.getTime() - a.datetime.getTime();
      if (timeCmp !== 0) return timeCmp;
      const rankCmp = a.ranking - b.ranking;
      if (rankCmp !== 0) return rankCmp;
      return b.id - a.id;
    });
    const st = sortedStandings[0];
    latestStanding = {
      id: st.id,
      studentId: st.studentId,
      type: st.type,
      datetime: st.datetime.toISOString(),
      ranking: st.ranking,
    };
  }

  const patch: StudentSyncLivePatch = {
    studentId,
    latestUscfRating: latestCurrent?.rating ?? latestOfficial?.rating ?? null,
    latestUscfCurrent: latestCurrent
      ? toRatingSnapshot(latestCurrent, currentDelta)
      : null,
    latestUscfOfficial: latestOfficial
      ? toRatingSnapshot(latestOfficial, officialDelta)
      : null,
    upcomingUscfOfficial: upcomingOfficial
      ? toRatingSnapshot(upcomingOfficial, upcomingDelta)
      : null,
    latestChessCom: latestChessCom
      ? toRatingSnapshot(latestChessCom, chessComDelta)
      : null,
    latestChessComRating: latestChessCom?.rating ?? null,
    latestStanding,
  };

  if ("uscfSyncedAt" in studentSyncUpdate) {
    patch.uscfSyncedAt = studentSyncUpdate.uscfSyncedAt
      ? studentSyncUpdate.uscfSyncedAt.toISOString()
      : null;
  }
  if ("chessComSyncedAt" in studentSyncUpdate) {
    patch.chessComSyncedAt = studentSyncUpdate.chessComSyncedAt
      ? studentSyncUpdate.chessComSyncedAt.toISOString()
      : null;
  }
  if ("uscfSyncError" in studentSyncUpdate) {
    patch.uscfSyncError = studentSyncUpdate.uscfSyncError ?? null;
  }
  if ("chessComSyncError" in studentSyncUpdate) {
    patch.chessComSyncError = studentSyncUpdate.chessComSyncError ?? null;
  }
  if ("uscfLastEventDate" in studentSyncUpdate) {
    patch.uscfLastEventDate = studentSyncUpdate.uscfLastEventDate ?? null;
  }

  return patch;
}

export async function syncRatings(options?: {
  studentId?: number;
  studentIds?: number[];
  status?: "active" | "inactive";
  executionId?: string;
  trigger?: "schedule" | "manual";
  latestPublishedTopReportDate?: string | null;
  signal?: AbortSignal;
  onStart?: (info: {
    syncedAt: string;
    totalStudents: number;
    latestPublishedTopReportDate: string | null;
  }) => void;
  onStudentSynced?: (event: {
    completed: number;
    total: number;
    result: RatingSyncStudentResult;
    patch: StudentSyncLivePatch;
  }) => void;
}): Promise<RatingSyncResultDto> {
  const startedAt = performance.now();
  const nowRun = new Date();
  const todayIso = getCurrentPacificTime(nowRun).date;
  const schedule = getUscfMonthlySchedule(nowRun);
  const trigger = options?.trigger ?? "manual";
  const targetStatus = options?.status ?? "active";
  const forceMonthly = options?.studentId !== undefined;
  const syncedAt = nowRun.toISOString();
  const signal = options?.signal;

  const db = getDb();
  const studentSelect = {
    id: students.id,
    name: students.name,
    isActive: students.isActive,
    uscfId: students.uscfId,
    chessComId: students.chessComId,
    uscfSyncedAt: students.uscfSyncedAt,
    chessComSyncedAt: students.chessComSyncedAt,
    uscfSyncError: students.uscfSyncError,
    chessComSyncError: students.chessComSyncError,
    uscfOfficialSyncedCycle: students.uscfOfficialSyncedCycle,
    uscfStandingsSyncedReportDate: students.uscfStandingsSyncedReportDate,
  };

  const hasExplicitStudentIds =
    options?.studentIds !== undefined && options.studentIds.length > 0;

  const query =
    options?.studentId !== undefined
      ? db
          .select(studentSelect)
          .from(students)
          .where(eq(students.id, options.studentId))
      : hasExplicitStudentIds
        ? db
            .select(studentSelect)
            .from(students)
            .where(
              options?.status !== undefined
                ? and(
                    inArray(students.id, options.studentIds!),
                    eq(students.isActive, options.status === "active")
                  )
                : inArray(students.id, options.studentIds!)
            )
        : db
            .select(studentSelect)
            .from(students)
            .where(
              targetStatus === "inactive"
                ? and(eq(students.isActive, false), isNotNull(students.uscfId))
                : and(
                    eq(students.isActive, true),
                    or(
                      isNotNull(students.uscfId),
                      isNotNull(students.chessComId)
                    )
                  )
            );

  const candidateStudents = await query;
  let targetStudents = candidateStudents
    .map((s) => ({
      id: s.id,
      name: s.name,
      isActive: s.isActive,
      uscfId: s.uscfId?.trim() || null,
      chessComId: s.chessComId?.trim() || null,
      uscfSyncedAt: s.uscfSyncedAt ?? null,
      chessComSyncedAt: s.chessComSyncedAt ?? null,
      uscfSyncError: s.uscfSyncError ?? null,
      chessComSyncError: s.chessComSyncError ?? null,
      uscfOfficialSyncedCycle: s.uscfOfficialSyncedCycle ?? null,
      uscfStandingsSyncedReportDate: s.uscfStandingsSyncedReportDate ?? null,
    }))
    .filter((s) => s.uscfId !== null || (s.isActive && s.chessComId !== null));

  if (hasExplicitStudentIds) {
    const orderMap = new Map(
      options!.studentIds!.map((id, index) => [id, index])
    );
    targetStudents = targetStudents.sort(
      (a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0)
    );
  } else if (options?.studentId === undefined) {
    targetStudents = targetStudents.sort(compareStudentsForSync);
  }

  if (targetStudents.length === 0) {
    const latestReport =
      options?.latestPublishedTopReportDate !== undefined
        ? options.latestPublishedTopReportDate
        : null;
    options?.onStart?.({
      syncedAt,
      totalStudents: 0,
      latestPublishedTopReportDate: latestReport,
    });
    metric("ratings_sync.runs", 1, { trigger, outcome: "success" });
    metric(
      "ratings_sync.duration_ms",
      Math.round(performance.now() - startedAt),
      { trigger, outcome: "success" }
    );
    metric("ratings_sync.students_processed", 0, { trigger });
    metric("ratings_sync.ratings_written", 0, { trigger });
    metric("ratings_sync.uscf_api_calls", 0, { trigger });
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
      officialSupplementsFetched: 0,
      standingsFetched: 0,
      uscfApiCalls: 0,
      rateLimited: false,
      remainingCount: 0,
      latestPublishedTopReportDate: latestReport,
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

  const rateLimitState = createUscfRateLimitState();
  let knownPublishedUpcomingCycle = existingRows.some(
    (r) =>
      r.source === "USCF Official" &&
      r.supplementDate !== null &&
      r.supplementDate >= schedule.nextSupplementMonth
  );

  const hasAnyUscfStudent = targetStudents.some((s) => s.uscfId !== null);
  let uscfApiCallsTotal = 0;
  let latestPublishedTopReportDate: string | null = null;
  if (options?.latestPublishedTopReportDate !== undefined) {
    latestPublishedTopReportDate = options.latestPublishedTopReportDate;
  } else if (hasAnyUscfStudent && !signal?.aborted) {
    latestPublishedTopReportDate = await fetchLatestUscfTopReportDate(
      rateLimitState,
      signal
    );
    uscfApiCallsTotal++;
  }

  options?.onStart?.({
    syncedAt,
    totalStudents: targetStudents.length,
    latestPublishedTopReportDate,
  });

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
  let officialSupplementsFetchedCount = 0;
  let standingsFetchedCount = 0;
  let completedCount = 0;
  let circuitBroken = false;
  let nextIndex = 0;

  async function processStudent(student: (typeof targetStudents)[number]) {
    if (signal?.aborted) return;

    const studentRows = [...(rowsByStudent.get(student.id) ?? [])];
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

    const officialActiveRows = studentRows
      .filter(
        (r) =>
          r.source === "USCF Official" &&
          (r.supplementDate === null || r.supplementDate <= todayIso)
      )
      .sort((a, b) => {
        const suppCmp = (b.supplementDate ?? "").localeCompare(
          a.supplementDate ?? ""
        );
        if (suppCmp !== 0) return suppCmp;
        const timeCmp = b.recordedAt.getTime() - a.recordedAt.getTime();
        if (timeCmp !== 0) return timeCmp;
        return b.id - a.id;
      });
    const latestOfficialInDb = officialActiveRows[0] ?? null;

    let upcomingOfficialInDb: RatingRow | null = null;
    for (const r of studentRows) {
      if (
        r.source === "USCF Official" &&
        r.supplementDate !== null &&
        r.supplementDate > todayIso
      ) {
        if (
          !upcomingOfficialInDb ||
          (upcomingOfficialInDb.supplementDate !== null &&
            r.supplementDate < upcomingOfficialInDb.supplementDate)
        ) {
          upcomingOfficialInDb = r;
        }
      }
    }
    const hasKnownOfficialRating = Boolean(
      latestOfficialInDb || upcomingOfficialInDb
    );
    const hasKnownRating = Boolean(
      hasKnownOfficialRating ||
        (!student.isActive && studentRows.some((r) => r.source === "USCF"))
    );

    const latestStandingMonthInDb =
      studentStandings.length > 0
        ? `${studentStandings[0].datetime.toISOString().slice(0, 7)}-01`
        : null;
    const hasExistingStandings = studentStandings.length > 0;

    const officialDecisionRef: { value: UscfOfficialFetchDecision | null } = {
      value: null,
    };
    const standingsDecisionRef: { value: UscfStandingsFetchDecision | null } = {
      value: null,
    };

    const uscfTask = student.uscfId
      ? fetchUscfPlayerRatings(student.uscfId, {
          shouldFetchSupplements: (latestSection) => {
            const decision = shouldFetchUscfOfficialSupplements({
              isActive: student.isActive,
              forceMonthly,
              syncedCycle: student.uscfOfficialSyncedCycle,
              schedule,
              latestOfficialInDb: latestOfficialInDb
                ? {
                    rating: latestOfficialInDb.rating,
                    isProvisional: latestOfficialInDb.isProvisional,
                    provisionalGames: latestOfficialInDb.provisionalGames,
                    supplementDate: latestOfficialInDb.supplementDate,
                  }
                : null,
              upcomingOfficialInDb: upcomingOfficialInDb
                ? {
                    rating: upcomingOfficialInDb.rating,
                    isProvisional: upcomingOfficialInDb.isProvisional,
                    provisionalGames: upcomingOfficialInDb.provisionalGames,
                    supplementDate: upcomingOfficialInDb.supplementDate,
                  }
                : null,
              latestSection,
              knownPublishedUpcomingCycle,
            });
            officialDecisionRef.value = decision;
            return decision.shouldFetch;
          },
          shouldFetchTopPlayerReports: (latestSection) => {
            const decision = shouldFetchUscfStandings({
              forceMonthly,
              isActive: student.isActive,
              syncedReportDate: student.uscfStandingsSyncedReportDate,
              latestPublishedTopReportDate,
              fallbackTopReportDate: schedule.fallbackTopReportDate,
              latestStandingMonthInDb,
              latestSection,
              hasExistingStandings,
            });
            standingsDecisionRef.value = decision;
            return decision.shouldFetch;
          },
          hasKnownOfficialRating,
          hasKnownRating,
          rateLimitState,
          signal,
        })
      : null;

    const chessComTask =
      student.isActive && student.chessComId
        ? fetchChessComRapidRating(student.chessComId)
        : null;

    const [uscfSettled, chessComSettled] = await Promise.all([
      uscfTask
        ? uscfTask.then(
            (value) => ({ ok: true as const, value }),
            (err: unknown) => ({ ok: false as const, err })
          )
        : Promise.resolve(null),
      chessComTask
        ? chessComTask.then(
            (value) => ({ ok: true as const, value }),
            (err: unknown) => ({ ok: false as const, err })
          )
        : Promise.resolve(null),
    ]);

    if (
      signal?.aborted &&
      ((uscfSettled && !uscfSettled.ok && isAbortError(uscfSettled.err)) ||
        (chessComSettled &&
          !chessComSettled.ok &&
          isAbortError(chessComSettled.err)))
    ) {
      return;
    }

    if (uscfSettled) {
      if (uscfSettled.ok) {
        const fetched = uscfSettled.value;
        uscfApiCallsTotal += fetched.apiCallsMade;
        currentRating = fetched.current?.rating ?? null;

        // Current (live) USCF Regular rating: insert only when changed from latest row.
        if (fetched.current) {
          const latestCurrent = studentRows.find((r) => r.source === "USCF");
          if (
            !latestCurrent ||
            !sameRatingMeta(latestCurrent, fetched.current)
          ) {
            const [insertedRow] = await db
              .insert(ratings)
              .values({
                studentId: student.id,
                source: "USCF",
                rating: fetched.current.rating,
                supplementDate: null,
                isProvisional: fetched.current.isProvisional,
                provisionalGames: fetched.current.provisionalGames,
                recordedAt: now,
              })
              .returning();
            studentRows.unshift(insertedRow);
            insertedCount++;
          }
        }

        // Official monthly supplement ratings (active + pre-published upcoming).
        if (fetched.officialSupplementsFetched) {
          officialSupplementsFetchedCount++;
          officialRating = fetched.activeOfficial?.rating ?? null;
          officialSupplementDate =
            fetched.activeOfficial?.supplementDate ?? null;
          upcomingOfficialRating = fetched.upcomingOfficial?.rating ?? null;
          upcomingSupplementDate =
            fetched.upcomingOfficial?.supplementDate ?? null;

          if (
            fetched.upcomingOfficial?.supplementDate &&
            fetched.upcomingOfficial.supplementDate >=
              schedule.nextSupplementMonth
          ) {
            knownPublishedUpcomingCycle = true;
          }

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
              const [insertedRow] = await db
                .insert(ratings)
                .values({
                  studentId: student.id,
                  source: "USCF Official",
                  rating: official.rating,
                  supplementDate: official.supplementDate,
                  isProvisional: official.isProvisional,
                  provisionalGames: official.provisionalGames,
                  recordedAt: now,
                })
                .returning();
              studentRows.unshift(insertedRow);
              insertedCount++;
            } else if (!sameRatingMeta(existing, official)) {
              const [updatedRow] = await db
                .update(ratings)
                .set({
                  rating: official.rating,
                  isProvisional: official.isProvisional,
                  provisionalGames: official.provisionalGames,
                  recordedAt: now,
                })
                .where(eq(ratings.id, existing.id))
                .returning();
              const idx = studentRows.findIndex((r) => r.id === existing.id);
              if (idx >= 0) {
                studentRows[idx] = updatedRow;
              }
              updatedCount++;
            }
          }

          studentSyncUpdate.uscfOfficialSyncedCycle =
            resolveOfficialCycleToRecord({
              schedule,
              fetchedUpcomingSupplementDate:
                fetched.upcomingOfficial?.supplementDate ?? null,
              knownPublishedUpcomingCycle,
              existingSyncedCycle: student.uscfOfficialSyncedCycle,
            });
        } else {
          officialRating = latestOfficialInDb?.rating ?? null;
          officialSupplementDate = latestOfficialInDb?.supplementDate ?? null;
          upcomingOfficialRating = upcomingOfficialInDb?.rating ?? null;
          upcomingSupplementDate = upcomingOfficialInDb?.supplementDate ?? null;
          if (officialDecisionRef.value?.cycleToStampIfSkipped) {
            studentSyncUpdate.uscfOfficialSyncedCycle =
              officialDecisionRef.value.cycleToStampIfSkipped;
          }
        }

        // Official monthly Top-100 standings.
        if (fetched.standingsFetched) {
          standingsFetchedCount++;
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

          const targetReportDate =
            standingsDecisionRef.value?.targetReportDate ??
            (latestPublishedTopReportDate ?? schedule.fallbackTopReportDate);
          const recordedReportDate =
            fetched.latestStandingReportDate &&
            fetched.latestStandingReportDate > targetReportDate
              ? fetched.latestStandingReportDate
              : targetReportDate;
          studentSyncUpdate.uscfStandingsSyncedReportDate = recordedReportDate;
        } else if (standingsDecisionRef.value?.reportDateToStampIfSkipped) {
          studentSyncUpdate.uscfStandingsSyncedReportDate =
            standingsDecisionRef.value.reportDateToStampIfSkipped;
        }

        studentSyncUpdate.uscfSyncedAt = now;
        studentSyncUpdate.uscfSyncError = null;
        studentSyncUpdate.uscfLastEventDate = fetched.latestSectionDate;
      } else {
        const err = uscfSettled.err;
        uscfErrorCount++;
        uscfError =
          err instanceof Error ? err.message : "Failed to fetch USCF ratings.";
        studentSyncUpdate.uscfSyncError = uscfError;
        if (
          isUscfRateLimitError(err) &&
          rateLimitState.consecutiveRateLimitErrors >= 2
        ) {
          circuitBroken = true;
        }
        console.error(
          `[ratings-sync] provider=uscf trigger=${trigger} execution=${options?.executionId ?? "manual"} studentId=${student.id} uscfId=${student.uscfId}: ${uscfError}`
        );
      }
    }

    if (chessComSettled) {
      if (chessComSettled.ok) {
        const fetched = chessComSettled.value;
        chessComRapidRating = fetched.rapidRating;

        if (fetched.rapidRating !== null) {
          const latestChessCom = studentRows.find(
            (r) => r.source === "chess.com"
          );
          if (
            !latestChessCom ||
            latestChessCom.rating !== fetched.rapidRating
          ) {
            const [insertedRow] = await db
              .insert(ratings)
              .values({
                studentId: student.id,
                source: "chess.com",
                rating: fetched.rapidRating,
                supplementDate: null,
                isProvisional: null,
                provisionalGames: null,
                recordedAt: now,
              })
              .returning();
            studentRows.unshift(insertedRow);
            insertedCount++;
          }
        }

        studentSyncUpdate.chessComSyncedAt = now;
        studentSyncUpdate.chessComSyncError = null;
      } else {
        const err = chessComSettled.err;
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

    const result: RatingSyncStudentResult = {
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
    };

    results.push(result);
    completedCount++;

    const patch = buildStudentSyncLivePatch({
      studentId: student.id,
      rows: studentRows,
      studentStandings,
      todayIso,
      studentSyncUpdate,
    });

    options?.onStudentSynced?.({
      completed: completedCount,
      total: targetStudents.length,
      result,
      patch,
    });
  }

  const concurrency = targetStudents.length <= 1 ? 1 : 2;
  const workers = Array.from({ length: concurrency }, async () => {
    while (true) {
      if (circuitBroken || signal?.aborted) break;
      const idx = nextIndex++;
      if (idx >= targetStudents.length) break;
      await processStudent(targetStudents[idx]);
    }
  });
  await Promise.all(workers);

  const outcome =
    failed === 0 ? "success" : succeeded === 0 ? "error" : "partial";
  metric("ratings_sync.runs", 1, { trigger, outcome });
  metric(
    "ratings_sync.duration_ms",
    Math.round(performance.now() - startedAt),
    { trigger, outcome }
  );
  metric("ratings_sync.students_processed", results.length, { trigger });
  metric("ratings_sync.ratings_written", totalInserted + totalUpdated, {
    trigger,
  });
  metric("ratings_sync.uscf_api_calls", uscfApiCallsTotal, { trigger });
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
    officialSupplementsFetched: officialSupplementsFetchedCount,
    standingsFetched: standingsFetchedCount,
    uscfApiCalls: uscfApiCallsTotal,
    rateLimited: circuitBroken,
    remainingCount: Math.max(0, targetStudents.length - results.length),
    latestPublishedTopReportDate,
    results,
  };
}
