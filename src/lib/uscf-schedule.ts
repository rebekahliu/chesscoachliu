import { addDaysToIsoDate } from "./pacific-time";

export const CENTRAL_TIMEZONE = "America/Chicago";

const ISO_MONTH_START_RE = /^(\d{4})-(\d{2})-01$/;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * Returns the first day of the given 1-indexed month as YYYY-MM-01.
 */
export function getMonthStartIso(year: number, month: number): string {
  return `${year}-${pad2(month)}-01`;
}

/**
 * Shifts a YYYY-MM-01 ISO date by `deltaMonths` months.
 */
export function shiftMonthStartIso(
  monthStartIso: string,
  deltaMonths: number
): string {
  const match = monthStartIso.match(ISO_MONTH_START_RE);
  if (!match) return monthStartIso;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const shifted = new Date(Date.UTC(year, monthIndex + deltaMonths, 1));
  return getMonthStartIso(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth() + 1
  );
}

/**
 * Computes the 3rd Wednesday of the given 1-indexed month as YYYY-MM-DD.
 * US Chess uses 11:45 PM Central Time on the 3rd Wednesday of month M as the
 * rating cutoff for the monthly official supplement dated (M+1)-01.
 */
export function getThirdWednesdayIso(year: number, month: number): string {
  const firstOfMonthDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); // 0=Sun..6=Sat
  const offsetToFirstWednesday = (3 - firstOfMonthDow + 7) % 7;
  const thirdWednesdayDay = 1 + offsetToFirstWednesday + 14; // 15..21
  return `${year}-${pad2(month)}-${pad2(thirdWednesdayDay)}`;
}

/**
 * Returns the current US Central Time (DST-aware) calendar date and minute-of-day.
 */
export function getCurrentCentralDateTime(now: Date = new Date()): {
  year: number;
  month: number;
  day: number;
  date: string;
  minutesFromMidnight: number;
} {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: CENTRAL_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);

  const year = Number(parts.find((p) => p.type === "year")?.value ?? 1970);
  const month = Number(parts.find((p) => p.type === "month")?.value ?? 1);
  const day = Number(parts.find((p) => p.type === "day")?.value ?? 1);
  const rawHour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);

  return {
    year,
    month,
    day,
    date: `${year}-${pad2(month)}-${pad2(day)}`,
    minutesFromMidnight: hour * 60 + minute,
  };
}

export interface UscfMonthlySchedule {
  centralDate: string;
  activeSupplementMonth: string;
  nextSupplementMonth: string;
  previousSupplementMonth: string;
  currentMonthCutoffDate: string;
  previousMonthCutoffDate: string;
  isPastCurrentMonthCutoff: boolean;
  latestExpectedSupplementMonth: string;
  latestExpectedCutoffDate: string;
  isPastPrePublishGracePeriod: boolean;
  fallbackTopReportDate: string;
}

/**
 * Computes the USCF monthly publication schedule relative to `now`:
 * - Official rating supplements cut off on the 3rd Wednesday of month M at
 *   11:45 PM US Central Time (`America/Chicago`) and become official on
 *   (M+1)-01. Pre-published upcoming supplements typically appear in the API
 *   within a few days after that cutoff.
 * - Top-100 standings publish separately around mid-month (15th–18th) with
 *   reportDate = YYYY-MM-01; prefer probing `/api/v1/top-players/RegularOverall`
 *   and use `fallbackTopReportDate` only if that probe fails.
 */
export function getUscfMonthlySchedule(
  now: Date = new Date()
): UscfMonthlySchedule {
  const central = getCurrentCentralDateTime(now);
  const activeSupplementMonth = getMonthStartIso(central.year, central.month);
  const nextSupplementMonth = shiftMonthStartIso(activeSupplementMonth, 1);
  const previousSupplementMonth = shiftMonthStartIso(activeSupplementMonth, -1);

  const prevMonthDate = new Date(Date.UTC(central.year, central.month - 2, 1));
  const currentMonthCutoffDate = getThirdWednesdayIso(
    central.year,
    central.month
  );
  const previousMonthCutoffDate = getThirdWednesdayIso(
    prevMonthDate.getUTCFullYear(),
    prevMonthDate.getUTCMonth() + 1
  );

  // Cutoff is 11:45 PM CT on the 3rd Wednesday of the month.
  const isPastCurrentMonthCutoff =
    central.date > currentMonthCutoffDate ||
    (central.date === currentMonthCutoffDate &&
      central.minutesFromMidnight >= 23 * 60 + 45);

  const latestExpectedSupplementMonth = isPastCurrentMonthCutoff
    ? nextSupplementMonth
    : activeSupplementMonth;
  const latestExpectedCutoffDate = isPastCurrentMonthCutoff
    ? currentMonthCutoffDate
    : previousMonthCutoffDate;

  // Give USCF up to 5 days after the 3rd-Wednesday cutoff to publish the upcoming list
  // before treating a silent cycle as finalized for inactive/unchanged players.
  const isPastPrePublishGracePeriod =
    isPastCurrentMonthCutoff &&
    central.date >= addDaysToIsoDate(currentMonthCutoffDate, 5);

  const fallbackTopReportDate =
    central.day >= 15 ? activeSupplementMonth : previousSupplementMonth;

  return {
    centralDate: central.date,
    activeSupplementMonth,
    nextSupplementMonth,
    previousSupplementMonth,
    currentMonthCutoffDate,
    previousMonthCutoffDate,
    isPastCurrentMonthCutoff,
    latestExpectedSupplementMonth,
    latestExpectedCutoffDate,
    isPastPrePublishGracePeriod,
    fallbackTopReportDate,
  };
}

export interface OfficialSupplementSnapshotInput {
  rating: number;
  isProvisional: boolean | null;
  provisionalGames: number | null;
  supplementDate: string | null;
}

export interface LatestSectionSnapshotInput {
  rating: number;
  isProvisional: boolean;
  provisionalGames: number | null;
  endDate: string | null;
}

export interface UscfOfficialFetchDecision {
  shouldFetch: boolean;
  reason: string;
  cycleToStampIfSkipped: string | null;
}

export function shouldFetchUscfOfficialSupplements(params: {
  isActive: boolean;
  forceMonthly?: boolean;
  syncedCycle: string | null;
  schedule: UscfMonthlySchedule;
  latestOfficialInDb: OfficialSupplementSnapshotInput | null;
  upcomingOfficialInDb: OfficialSupplementSnapshotInput | null;
  latestSection: LatestSectionSnapshotInput | null;
  knownPublishedUpcomingCycle: boolean;
}): UscfOfficialFetchDecision {
  const {
    isActive,
    forceMonthly,
    syncedCycle,
    schedule,
    latestOfficialInDb,
    upcomingOfficialInDb,
    latestSection,
    knownPublishedUpcomingCycle,
  } = params;

  if (!isActive) {
    return { shouldFetch: false, reason: "inactive", cycleToStampIfSkipped: null };
  }
  if (forceMonthly) {
    return { shouldFetch: true, reason: "forced", cycleToStampIfSkipped: null };
  }

  const effectiveOfficial = upcomingOfficialInDb ?? latestOfficialInDb;

  if (syncedCycle === null) {
    return {
      shouldFetch: true,
      reason: "never_synced",
      cycleToStampIfSkipped: null,
    };
  }
  if (syncedCycle < schedule.activeSupplementMonth) {
    return {
      shouldFetch: true,
      reason: "missed_active_cycle",
      cycleToStampIfSkipped: null,
    };
  }
  if (!effectiveOfficial && latestSection !== null) {
    return {
      shouldFetch: true,
      reason: "missing_official_row",
      cycleToStampIfSkipped: null,
    };
  }

  if (!schedule.isPastCurrentMonthCutoff) {
    return {
      shouldFetch: false,
      reason: "up_to_date",
      cycleToStampIfSkipped: null,
    };
  }

  const targetCycle = schedule.nextSupplementMonth;
  if (syncedCycle >= targetCycle) {
    return {
      shouldFetch: false,
      reason: "up_to_date",
      cycleToStampIfSkipped: null,
    };
  }
  if (
    upcomingOfficialInDb?.supplementDate &&
    upcomingOfficialInDb.supplementDate >= targetCycle
  ) {
    return {
      shouldFetch: false,
      reason: "already_has_upcoming_row",
      cycleToStampIfSkipped: targetCycle,
    };
  }

  // USCF only emits a new supplement row when a player's rating changed.
  // If the latest rated section exactly matches their last official rating and
  // ended before that supplement took effect, no new supplement row is expected.
  const noNewRatedActivity =
    latestSection !== null &&
    latestOfficialInDb !== null &&
    latestSection.rating === latestOfficialInDb.rating &&
    Boolean(latestOfficialInDb.isProvisional) === latestSection.isProvisional &&
    (latestOfficialInDb.provisionalGames ?? null) ===
      latestSection.provisionalGames &&
    (latestSection.endDate === null ||
      (latestOfficialInDb.supplementDate !== null &&
        latestSection.endDate < latestOfficialInDb.supplementDate));

  if (noNewRatedActivity) {
    return {
      shouldFetch: false,
      reason: "no_new_rated_activity",
      cycleToStampIfSkipped:
        knownPublishedUpcomingCycle || schedule.isPastPrePublishGracePeriod
          ? targetCycle
          : null,
    };
  }

  return {
    shouldFetch: true,
    reason: "new_cycle_due",
    cycleToStampIfSkipped: null,
  };
}

export function resolveOfficialCycleToRecord(params: {
  schedule: UscfMonthlySchedule;
  fetchedUpcomingSupplementDate: string | null;
  knownPublishedUpcomingCycle: boolean;
  existingSyncedCycle: string | null;
}): string {
  const {
    schedule,
    fetchedUpcomingSupplementDate,
    knownPublishedUpcomingCycle,
    existingSyncedCycle,
  } = params;

  if (!schedule.isPastCurrentMonthCutoff) {
    return existingSyncedCycle &&
      existingSyncedCycle > schedule.activeSupplementMonth
      ? existingSyncedCycle
      : schedule.activeSupplementMonth;
  }

  const upcomingIsPublished =
    (fetchedUpcomingSupplementDate !== null &&
      fetchedUpcomingSupplementDate >= schedule.nextSupplementMonth) ||
    knownPublishedUpcomingCycle ||
    schedule.isPastPrePublishGracePeriod;

  if (upcomingIsPublished) {
    return schedule.nextSupplementMonth;
  }

  return existingSyncedCycle &&
    existingSyncedCycle >= schedule.activeSupplementMonth
    ? existingSyncedCycle
    : schedule.activeSupplementMonth;
}

export interface UscfStandingsFetchDecision {
  shouldFetch: boolean;
  targetReportDate: string;
  reason: string;
  reportDateToStampIfSkipped: string | null;
}

export function shouldFetchUscfStandings(params: {
  forceMonthly?: boolean;
  isActive?: boolean;
  syncedReportDate: string | null;
  latestPublishedTopReportDate: string | null;
  fallbackTopReportDate: string;
  latestStandingMonthInDb: string | null;
  latestSection?: LatestSectionSnapshotInput | null;
  hasExistingStandings?: boolean;
}): UscfStandingsFetchDecision {
  const {
    forceMonthly,
    isActive,
    syncedReportDate,
    latestPublishedTopReportDate,
    fallbackTopReportDate,
    latestStandingMonthInDb,
    latestSection,
    hasExistingStandings,
  } = params;

  const targetReportDate = latestPublishedTopReportDate ?? fallbackTopReportDate;

  if (forceMonthly) {
    return {
      shouldFetch: true,
      targetReportDate,
      reason: "forced",
      reportDateToStampIfSkipped: null,
    };
  }
  if (latestSection === null && !hasExistingStandings) {
    return {
      shouldFetch: false,
      targetReportDate,
      reason: "no_rated_sections",
      reportDateToStampIfSkipped: targetReportDate,
    };
  }
  if (
    isActive === false &&
    syncedReportDate !== null &&
    latestSection !== undefined
  ) {
    const activityCutoff = shiftMonthStartIso(targetReportDate, -14);
    if (
      latestSection === null ||
      (latestSection.endDate !== null && latestSection.endDate < activityCutoff)
    ) {
      return {
        shouldFetch: false,
        targetReportDate,
        reason: "inactive_no_recent_activity",
        reportDateToStampIfSkipped: targetReportDate,
      };
    }
  }
  if (syncedReportDate === null) {
    return {
      shouldFetch: true,
      targetReportDate,
      reason: "never_synced",
      reportDateToStampIfSkipped: null,
    };
  }
  if (syncedReportDate < targetReportDate) {
    return {
      shouldFetch: true,
      targetReportDate,
      reason: "new_report_published",
      reportDateToStampIfSkipped: null,
    };
  }
  if (
    latestStandingMonthInDb !== null &&
    syncedReportDate < latestStandingMonthInDb
  ) {
    return {
      shouldFetch: true,
      targetReportDate,
      reason: "stale_marker",
      reportDateToStampIfSkipped: null,
    };
  }

  return {
    shouldFetch: false,
    targetReportDate,
    reason: "up_to_date",
    reportDateToStampIfSkipped: null,
  };
}
