import assert from "node:assert/strict";
import type { RatingRow, StandingRow } from "../src/db/schema";
import {
  compareStudentsForSync,
  getStudentLeastRecentSyncMs,
  type SyncPriorityStudentInput,
} from "../src/lib/format";
import { buildStudentSyncLivePatch } from "../src/lib/ratings-sync";
import { shouldFetchUscfStandings } from "../src/lib/uscf-schedule";
import {
  acquireUscfRequestSlot,
  createUscfRateLimitState,
  isUscfRateLimitError,
  parseRetryAfterMs,
  UscfRateLimitError,
} from "../src/lib/uscf-sync";

function testShouldFetchUscfStandings() {
  // 1. Force monthly always fetches
  const forced = shouldFetchUscfStandings({
    forceMonthly: true,
    isActive: false,
    syncedReportDate: "2026-12-01",
    latestPublishedTopReportDate: "2026-12-01",
    fallbackTopReportDate: "2026-12-01",
    latestStandingMonthInDb: null,
    latestSection: null,
    hasExistingStandings: false,
  });
  assert.equal(forced.shouldFetch, true);
  assert.equal(forced.reason, "forced");
  assert.equal(forced.reportDateToStampIfSkipped, null);

  // 2. Unrated player with no standings history skips & stamps target report date
  const unrated = shouldFetchUscfStandings({
    isActive: false,
    syncedReportDate: null,
    latestPublishedTopReportDate: "2026-12-01",
    fallbackTopReportDate: "2026-11-01",
    latestStandingMonthInDb: null,
    latestSection: null,
    hasExistingStandings: false,
  });
  assert.equal(unrated.shouldFetch, false);
  assert.equal(unrated.reason, "no_rated_sections");
  assert.equal(unrated.reportDateToStampIfSkipped, "2026-12-01");

  // 3. Previously synced long-inactive player skips & stamps target report date
  const longInactive = shouldFetchUscfStandings({
    isActive: false,
    syncedReportDate: "2026-11-01",
    latestPublishedTopReportDate: "2026-12-01",
    fallbackTopReportDate: "2026-11-01",
    latestStandingMonthInDb: null,
    latestSection: {
      rating: 1200,
      isProvisional: false,
      provisionalGames: null,
      endDate: "2025-06-01",
    },
    hasExistingStandings: false,
  });
  assert.equal(longInactive.shouldFetch, false);
  assert.equal(longInactive.reason, "inactive_no_recent_activity");
  assert.equal(longInactive.reportDateToStampIfSkipped, "2026-12-01");

  // 4. First-ever sync for rated inactive player still fetches
  const firstInactiveRated = shouldFetchUscfStandings({
    isActive: false,
    syncedReportDate: null,
    latestPublishedTopReportDate: "2026-12-01",
    fallbackTopReportDate: "2026-11-01",
    latestStandingMonthInDb: null,
    latestSection: {
      rating: 1200,
      isProvisional: false,
      provisionalGames: null,
      endDate: "2024-01-10",
    },
    hasExistingStandings: false,
  });
  assert.equal(firstInactiveRated.shouldFetch, true);
  assert.equal(firstInactiveRated.reason, "never_synced");
  assert.equal(firstInactiveRated.reportDateToStampIfSkipped, null);

  // 5. Recently active inactive player fetches when a new report is published
  const recentInactive = shouldFetchUscfStandings({
    isActive: false,
    syncedReportDate: "2026-11-01",
    latestPublishedTopReportDate: "2026-12-01",
    fallbackTopReportDate: "2026-11-01",
    latestStandingMonthInDb: null,
    latestSection: {
      rating: 1850,
      isProvisional: false,
      provisionalGames: null,
      endDate: "2026-11-15",
    },
    hasExistingStandings: true,
  });
  assert.equal(recentInactive.shouldFetch, true);
  assert.equal(recentInactive.reason, "new_report_published");
  assert.equal(recentInactive.reportDateToStampIfSkipped, null);

  // 6. Active player fetches even if latest section is older than 14 months
  const activeOldSection = shouldFetchUscfStandings({
    isActive: true,
    syncedReportDate: "2026-11-01",
    latestPublishedTopReportDate: "2026-12-01",
    fallbackTopReportDate: "2026-11-01",
    latestStandingMonthInDb: null,
    latestSection: {
      rating: 1850,
      isProvisional: false,
      provisionalGames: null,
      endDate: "2024-01-01",
    },
    hasExistingStandings: true,
  });
  assert.equal(activeOldSection.shouldFetch, true);
  assert.equal(activeOldSection.reason, "new_report_published");

  // 7. Up-to-date active player skips without stamping
  const upToDate = shouldFetchUscfStandings({
    isActive: true,
    syncedReportDate: "2026-12-01",
    latestPublishedTopReportDate: "2026-12-01",
    fallbackTopReportDate: "2026-11-01",
    latestStandingMonthInDb: "2026-12-01",
    latestSection: {
      rating: 1850,
      isProvisional: false,
      provisionalGames: null,
      endDate: "2026-11-15",
    },
    hasExistingStandings: true,
  });
  assert.equal(upToDate.shouldFetch, false);
  assert.equal(upToDate.reason, "up_to_date");
  assert.equal(upToDate.reportDateToStampIfSkipped, null);
}

async function testRateLimitPacer() {
  const err = new UscfRateLimitError("Too many requests", 429, 2000);
  assert.equal(isUscfRateLimitError(err), true);
  assert.equal(isUscfRateLimitError(new Error("other")), false);
  assert.equal(err.status, 429);
  assert.equal(err.retryAfterMs, 2000);

  // parseRetryAfterMs capped at 8_000ms
  assert.equal(parseRetryAfterMs("30"), 8000);
  assert.equal(parseRetryAfterMs("0"), 500);
  assert.equal(parseRetryAfterMs("3"), 3000);

  const state = createUscfRateLimitState(true);
  assert.equal(state.minIntervalMs, 80);
  assert.equal(state.consecutiveRateLimitErrors, 0);

  const timestamps: number[] = [];
  await Promise.all([
    acquireUscfRequestSlot(state).then(() => timestamps.push(Date.now())),
    acquireUscfRequestSlot(state).then(() => timestamps.push(Date.now())),
    acquireUscfRequestSlot(state).then(() => timestamps.push(Date.now())),
  ]);
  assert.equal(timestamps.length, 3);
  const totalElapsed = timestamps[2] - timestamps[0];
  assert.ok(
    totalElapsed >= 120,
    `Expected paced requests to take >= 120ms, got ${totalElapsed}ms`
  );
}

function testBuildStudentSyncLivePatch() {
  const rows: RatingRow[] = [
    {
      id: 1,
      studentId: 42,
      source: "USCF",
      rating: 1400,
      supplementDate: null,
      isProvisional: false,
      provisionalGames: null,
      recordedAt: new Date("2026-10-01T12:00:00.000Z"),
    },
    {
      id: 2,
      studentId: 42,
      source: "USCF",
      rating: 1465,
      supplementDate: null,
      isProvisional: false,
      provisionalGames: null,
      recordedAt: new Date("2026-12-28T12:00:00.000Z"),
    },
    {
      id: 3,
      studentId: 42,
      source: "USCF Official",
      rating: 1380,
      supplementDate: "2026-11-01",
      isProvisional: false,
      provisionalGames: null,
      recordedAt: new Date("2026-11-01T12:00:00.000Z"),
    },
    {
      id: 4,
      studentId: 42,
      source: "USCF Official",
      rating: 1420,
      supplementDate: "2026-12-01",
      isProvisional: false,
      provisionalGames: null,
      recordedAt: new Date("2026-12-01T12:00:00.000Z"),
    },
    {
      id: 5,
      studentId: 42,
      source: "USCF Official",
      rating: 1455,
      supplementDate: "2027-01-01",
      isProvisional: false,
      provisionalGames: null,
      recordedAt: new Date("2026-12-22T12:00:00.000Z"),
    },
    {
      id: 6,
      studentId: 42,
      source: "chess.com",
      rating: 1600,
      supplementDate: null,
      isProvisional: null,
      provisionalGames: null,
      recordedAt: new Date("2026-11-15T12:00:00.000Z"),
    },
    {
      id: 7,
      studentId: 42,
      source: "chess.com",
      rating: 1630,
      supplementDate: null,
      isProvisional: null,
      provisionalGames: null,
      recordedAt: new Date("2026-12-28T12:00:00.000Z"),
    },
  ];

  const standingsRows: StandingRow[] = [
    {
      id: 10,
      studentId: 42,
      type: "USCF Top 100",
      datetime: new Date("2026-12-01T12:00:00.000Z"),
      ranking: 42,
    },
    {
      id: 11,
      studentId: 42,
      type: "USCF Age 10 Top 100",
      datetime: new Date("2026-12-01T12:00:00.000Z"),
      ranking: 12,
    },
    {
      id: 12,
      studentId: 42,
      type: "USCF Age 10 Top 100",
      datetime: new Date("2026-11-01T12:00:00.000Z"),
      ranking: 5,
    },
  ];

  const syncedAt = new Date("2026-12-28T12:00:00.000Z");
  const patch = buildStudentSyncLivePatch({
    studentId: 42,
    rows,
    studentStandings: standingsRows,
    todayIso: "2026-12-28",
    studentSyncUpdate: {
      uscfSyncedAt: syncedAt,
      uscfSyncError: null,
    },
  });

  assert.equal(patch.studentId, 42);
  assert.equal(patch.uscfSyncedAt, syncedAt.toISOString());
  assert.equal(patch.uscfSyncError, null);
  assert.equal("chessComSyncedAt" in patch, false);
  assert.equal("chessComSyncError" in patch, false);
  assert.equal(patch.latestUscfRating, 1465);
  assert.equal(patch.latestUscfCurrent?.rating, 1465);
  assert.equal(patch.latestUscfCurrent?.delta, 65);
  assert.equal(patch.latestUscfOfficial?.rating, 1420);
  assert.equal(patch.latestUscfOfficial?.delta, 40);
  assert.equal(patch.upcomingUscfOfficial?.rating, 1455);
  assert.equal(patch.upcomingUscfOfficial?.delta, 35);
  assert.equal(patch.latestChessComRating, 1630);
  assert.equal(patch.latestChessCom?.delta, 30);
  assert.equal(patch.latestStanding?.ranking, 12);
  assert.equal(patch.latestStanding?.type, "USCF Age 10 Top 100");
}

function testCompareStudentsForSync() {
  const t1 = "2026-12-01T10:00:00.000Z";
  const t2 = "2026-12-10T10:00:00.000Z";
  const t3 = "2026-12-20T10:00:00.000Z";
  const t4 = "2026-12-25T10:00:00.000Z";

  const students: SyncPriorityStudentInput[] = [
    // Most recently synced, even with an error, should still come after older/never-synced
    {
      id: 1,
      isActive: true,
      uscfId: "100001",
      chessComId: null,
      uscfSyncedAt: t4,
      chessComSyncedAt: null,
      uscfSyncError: "HTTP 429",
    },
    // Active chess.com-only student synced at t2 (should NOT look never-synced)
    {
      id: 2,
      isActive: true,
      uscfId: null,
      chessComId: "player2",
      uscfSyncedAt: null,
      chessComSyncedAt: t2,
    },
    // Active student with both providers: USCF at t3, chess.com at t1 -> effective t1
    {
      id: 3,
      isActive: true,
      uscfId: "100003",
      chessComId: "player3",
      uscfSyncedAt: t3,
      chessComSyncedAt: t1,
    },
    // Never-synced active student (no error)
    {
      id: 4,
      isActive: true,
      uscfId: "100004",
      chessComId: null,
      uscfSyncedAt: null,
      chessComSyncedAt: null,
    },
    // Active student with USCF synced at t4, chess.com never synced -> effective null
    {
      id: 5,
      isActive: true,
      uscfId: "100005",
      chessComId: "player5",
      uscfSyncedAt: t4,
      chessComSyncedAt: null,
      chessComSyncError: "HTTP 500",
    },
    // Inactive student with USCF synced at t3, chess.com never synced -> ignores chess.com
    {
      id: 6,
      isActive: false,
      uscfId: "100006",
      chessComId: "player6",
      uscfSyncedAt: new Date(t3),
      chessComSyncedAt: null,
      chessComSyncError: "stale chess.com error",
    },
    // Inactive student synced at t3 with USCF error -> ties with #6, error breaks tie
    {
      id: 7,
      isActive: false,
      uscfId: "100007",
      chessComId: null,
      uscfSyncedAt: t3,
      chessComSyncedAt: null,
      uscfSyncError: "HTTP 429",
    },
  ];

  assert.equal(getStudentLeastRecentSyncMs(students[1]), Date.parse(t2));
  assert.equal(getStudentLeastRecentSyncMs(students[2]), Date.parse(t1));
  assert.equal(getStudentLeastRecentSyncMs(students[4]), null);
  assert.equal(getStudentLeastRecentSyncMs(students[5]), Date.parse(t3));

  const sortedIds = [...students].sort(compareStudentsForSync).map((s) => s.id);
  // Nulls first (errored #5 before clean #4), then t1 (#3), t2 (#2), t3 (errored #7 before clean #6), t4 (#1)
  assert.deepEqual(sortedIds, [5, 4, 3, 2, 7, 6, 1]);

  // Verify id tie-break when timestamps and error state match
  const tieA: SyncPriorityStudentInput = {
    id: 10,
    isActive: false,
    uscfId: "100010",
    chessComId: null,
    uscfSyncedAt: t2,
    chessComSyncedAt: null,
  };
  const tieB: SyncPriorityStudentInput = {
    id: 8,
    isActive: false,
    uscfId: "100008",
    chessComId: null,
    uscfSyncedAt: t2,
    chessComSyncedAt: null,
  };
  assert.deepEqual([tieA, tieB].sort(compareStudentsForSync).map((s) => s.id), [8, 10]);
}

async function main() {
  testShouldFetchUscfStandings();
  await testRateLimitPacer();
  testBuildStudentSyncLivePatch();
  testCompareStudentsForSync();
  console.log("All ratings sync unit tests passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
