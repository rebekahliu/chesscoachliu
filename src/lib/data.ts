import { and, asc, desc, eq, gte, inArray, isNotNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { classifyDatabaseError, getDb, isDatabaseConfigured } from "@/db";
import {
  availabilityOverrides,
  availabilityRules,
  classes,
  classSchedules,
  enrollmentOverrides,
  householdPayers,
  households,
  incomingPayments,
  payments,
  ratings,
  scheduleOverrides,
  sessions,
  sessionStudents,
  standings,
  studentClasses,
  students,
  type EnrollmentOverrideRow,
  type RatingRow,
} from "@/db/schema";
import {
  computeMonthlyBookkeeping,
  formatHouseholdLabel,
  fromCents,
  getCurrentYearMonthKey,
  getEffectiveSessionDuration,
  getEffectiveSessionRate,
  isValidYearMonthKey,
  toCents,
} from "./billing";
import {
  resolveWeekCalendar,
  type CalendarSessionMatchInput,
} from "./calendar-engine";
import {
  getEnrollmentOverrideStatus,
  resolveStudentClassesOnDate,
} from "./enrollments";
import { weekdayOrder } from "./format";
import {
  addDaysToIsoDate,
  getCurrentPacificTime,
  getPacificWeekStart,
  isValidIsoDate,
  pacificDateTimeToIso,
} from "./pacific-time";
import {
  findPossibleDuplicatePayment,
  matchIncomingPaymentToHousehold,
} from "./payment-matcher";
import type {
  AvailabilityOverrideDto,
  AvailabilityOverrideKind,
  AvailabilityRuleDto,
  CalendarStudentOption,
  ClassDto,
  ClassLocation,
  ClassScheduleDto,
  DashboardStatsDto,
  DatabaseStatus,
  EnrollmentOverrideDto,
  EnrollmentOverrideKind,
  HealthPayload,
  HouseholdOptionDto,
  HouseholdPayerDto,
  IncomingPaymentDto,
  IncomingPaymentParseStatus,
  IncomingPaymentSource,
  IncomingPaymentStatus,
  PaymentDto,
  PaymentsBookkeepingPayloadDto,
  PaymentSource,
  PaymentSummaryDto,
  RatingDto,
  RatingSnapshotDto,
  RatingSource,
  RefItem,
  ResendConfigStatusDto,
  ScheduleOverrideDto,
  ScheduleOverrideKind,
  SessionDto,
  StandingDto,
  WeekCalendarDto,
  StudentDetailDto,
  StudentGender,
  StudentOptionItem,
  StudentSummaryDto,
} from "./types";

function toRatingDto(r: RatingRow): RatingDto {
  return {
    id: r.id,
    studentId: r.studentId,
    source: r.source as RatingSource,
    rating: r.rating,
    supplementDate: r.supplementDate ?? null,
    isProvisional: r.isProvisional ?? null,
    provisionalGames: r.provisionalGames ?? null,
    recordedAt: r.recordedAt.toISOString(),
  };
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

function getMonthStartIso(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), 1);
}

function toDbStatusFromError(err: unknown): DatabaseStatus {
  const classified = classifyDatabaseError(err);
  if (classified.code === "DB_UNCONFIGURED") {
    return {
      status: "unconfigured",
      schemaReady: false,
      message: classified.message,
    };
  }
  if (classified.code === "DB_NEEDS_MIGRATION") {
    return {
      status: "needs_migration",
      schemaReady: false,
      message: classified.message,
    };
  }
  return {
    status: "error",
    schemaReady: false,
    message: classified.message,
  };
}

function unconfiguredStatus(): DatabaseStatus {
  return {
    status: "unconfigured",
    schemaReady: false,
    message:
      "DATABASE_URL is not configured. Add your Neon connection string to .env.local or Vercel environment variables.",
  };
}

function groupSchedulesByClass(
  rows: { id: number; classId: number; dayOfWeek: number; startTime: string }[]
): Map<number, ClassScheduleDto[]> {
  const byClass = new Map<number, ClassScheduleDto[]>();
  for (const row of rows) {
    const list = byClass.get(row.classId) ?? [];
    list.push({
      id: row.id,
      dayOfWeek: row.dayOfWeek,
      startTime: row.startTime,
    });
    byClass.set(row.classId, list);
  }
  for (const list of byClass.values()) {
    list.sort((a, b) => {
      const dayDiff = weekdayOrder(a.dayOfWeek) - weekdayOrder(b.dayOfWeek);
      if (dayDiff !== 0) return dayDiff;
      return a.startTime.localeCompare(b.startTime);
    });
  }
  return byClass;
}

function mapEnrollmentOverrideRows(
  rows: EnrollmentOverrideRow[],
  classNameById: Map<number, string>,
  studentNameById?: Map<number, string>
): EnrollmentOverrideDto[] {
  return rows.map((row) => ({
    id: row.id,
    studentId: row.studentId,
    ...(studentNameById ? { studentName: studentNameById.get(row.studentId) } : {}),
    kind: row.kind as EnrollmentOverrideKind,
    classId: row.classId ?? null,
    className:
      row.classId !== null ? (classNameById.get(row.classId) ?? null) : null,
    replacesClassId: row.replacesClassId ?? null,
    replacesClassName:
      row.replacesClassId !== null
        ? (classNameById.get(row.replacesClassId) ?? null)
        : null,
    startDate: row.startDate,
    endDate: row.endDate,
    note: row.note ?? null,
    createdAt: row.createdAt.toISOString(),
  }));
}

function groupOverridesByStudent(
  overrides: EnrollmentOverrideDto[]
): Map<number, EnrollmentOverrideDto[]> {
  const map = new Map<number, EnrollmentOverrideDto[]>();
  for (const ov of overrides) {
    const list = map.get(ov.studentId) ?? [];
    list.push(ov);
    map.set(ov.studentId, list);
  }
  return map;
}

export async function checkDatabaseHealth(): Promise<HealthPayload> {
  const timestamp = new Date().toISOString();

  if (!isDatabaseConfigured()) {
    return {
      app: "ok",
      database: unconfiguredStatus(),
      timestamp,
    };
  }

  const startedAt = performance.now();

  try {
    const db = getDb();
    const result = await db.execute<{
      version: string;
      students_ready: boolean;
      classes_ready: boolean;
      class_schedules_ready: boolean;
      schedule_overrides_ready: boolean;
      availability_rules_ready: boolean;
      availability_overrides_ready: boolean;
      ratings_ready: boolean;
      standings_ready: boolean;
      households_ready: boolean;
      payments_ready: boolean;
      incoming_payments_ready: boolean;
      household_payers_ready: boolean;
      sessions_ready: boolean;
      student_classes_ready: boolean;
      enrollment_overrides_ready: boolean;
      session_students_ready: boolean;
    }>(
      sql`SELECT
        version() AS version,
        to_regclass('public.students') IS NOT NULL AS students_ready,
        to_regclass('public.classes') IS NOT NULL AS classes_ready,
        to_regclass('public.class_schedules') IS NOT NULL AS class_schedules_ready,
        to_regclass('public.schedule_overrides') IS NOT NULL AS schedule_overrides_ready,
        to_regclass('public.availability_rules') IS NOT NULL AS availability_rules_ready,
        to_regclass('public.availability_overrides') IS NOT NULL AS availability_overrides_ready,
        to_regclass('public.ratings') IS NOT NULL AS ratings_ready,
        to_regclass('public.standings') IS NOT NULL AS standings_ready,
        to_regclass('public.households') IS NOT NULL AS households_ready,
        to_regclass('public.payments') IS NOT NULL AS payments_ready,
        to_regclass('public.incoming_payments') IS NOT NULL AS incoming_payments_ready,
        to_regclass('public.household_payers') IS NOT NULL AS household_payers_ready,
        to_regclass('public.sessions') IS NOT NULL AS sessions_ready,
        to_regclass('public.student_classes') IS NOT NULL AS student_classes_ready,
        to_regclass('public.enrollment_overrides') IS NOT NULL AS enrollment_overrides_ready,
        to_regclass('public.session_students') IS NOT NULL AS session_students_ready`
    );

    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    const row = result.rows[0];
    const postgresVersion = formatPostgresVersion(row?.version);
    const schemaReady = Boolean(
      row?.students_ready &&
        row?.classes_ready &&
        row?.class_schedules_ready &&
        row?.schedule_overrides_ready &&
        row?.availability_rules_ready &&
        row?.availability_overrides_ready &&
        row?.ratings_ready &&
        row?.standings_ready &&
        row?.households_ready &&
        row?.payments_ready &&
        row?.incoming_payments_ready &&
        row?.household_payers_ready &&
        row?.sessions_ready &&
        row?.student_classes_ready &&
        row?.enrollment_overrides_ready &&
        row?.session_students_ready
    );

    if (!schemaReady) {
      return {
        app: "ok",
        database: {
          status: "needs_migration",
          latencyMs,
          postgresVersion,
          schemaReady: false,
          message:
            "Connected to PostgreSQL, but the Chess Coach Liu tables are missing. Run `npm run db:migrate` to apply migrations.",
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
        schemaReady: true,
        message: "Connected to PostgreSQL and all tables are ready.",
      },
      timestamp,
    };
  } catch (err) {
    return {
      app: "ok",
      database: toDbStatusFromError(err),
      timestamp,
    };
  }
}

export function buildPaymentSummary(paymentList: PaymentDto[]): PaymentSummaryDto {
  const monthStart = getMonthStartIso().getTime();
  let totalPaid = 0;
  let paidThisMonth = 0;
  const bySource: Record<PaymentSource, number> = {
    paypal: 0,
    zelle: 0,
    cash: 0,
  };

  for (const p of paymentList) {
    totalPaid += p.amount;
    if (p.source in bySource) {
      bySource[p.source] += p.amount;
    }
    const ts = Date.parse(p.datetime);
    if (!Number.isNaN(ts) && ts >= monthStart) {
      paidThisMonth += p.amount;
    }
  }

  return {
    totalPaid: Math.round(totalPaid * 100) / 100,
    paidThisMonth: Math.round(paidThisMonth * 100) / 100,
    bySource: {
      paypal: Math.round(bySource.paypal * 100) / 100,
      zelle: Math.round(bySource.zelle * 100) / 100,
      cash: Math.round(bySource.cash * 100) / 100,
    },
  };
}

export async function getStudentsSummary(): Promise<{
  dbStatus: DatabaseStatus;
  students: StudentSummaryDto[];
  classes: ClassDto[];
  stats: DashboardStatsDto;
}> {
  const emptyStats: DashboardStatsDto = {
    totalStudents: 0,
    femaleCount: 0,
    maleCount: 0,
    activeClasses: 0,
    avgUscfLive: null,
    uscfRatedCount: 0,
    uscfGainers: 0,
    uscfDecliners: 0,
  };

  if (!isDatabaseConfigured()) {
    return {
      dbStatus: unconfiguredStatus(),
      students: [],
      classes: [],
      stats: emptyStats,
    };
  }

  try {
    const db = getDb();
    const [
      studentRows,
      classRows,
      scheduleRows,
      enrollmentRows,
      enrollmentOverrideRows,
      ratingRows,
      standingRows,
      sessionRows,
      sessionStudentRows,
    ] = await Promise.all([
      db.select().from(students).orderBy(students.name, students.id),
      db.select().from(classes).orderBy(classes.name, classes.id),
      db.select().from(classSchedules),
      db.select().from(studentClasses),
      db
        .select()
        .from(enrollmentOverrides)
        .orderBy(
          asc(enrollmentOverrides.startDate),
          asc(enrollmentOverrides.endDate),
          asc(enrollmentOverrides.id)
        ),
      db.select().from(ratings).orderBy(desc(ratings.recordedAt), desc(ratings.id)),
      db
        .select()
        .from(standings)
        .orderBy(desc(standings.datetime), asc(standings.ranking), desc(standings.id)),
      db.select().from(sessions).orderBy(desc(sessions.datetime), desc(sessions.id)),
      db.select().from(sessionStudents),
    ]);

    const schedulesByClass = groupSchedulesByClass(scheduleRows);

    const classById = new Map<number, (typeof classRows)[number]>();
    const classNameById = new Map<number, string>();
    const classEnrollmentCount = new Map<number, number>();
    const classSessionCount = new Map<number, number>();
    for (const c of classRows) {
      classById.set(c.id, c);
      classNameById.set(c.id, c.name);
      classEnrollmentCount.set(c.id, 0);
      classSessionCount.set(c.id, 0);
    }

    const todayIso = getCurrentPacificTime().date;
    const activeStudentIds = new Set(
      studentRows.filter((s) => s.isActive).map((s) => s.id)
    );
    const baseClassIdsByStudent = new Map<number, number[]>();
    for (const e of enrollmentRows) {
      const list = baseClassIdsByStudent.get(e.studentId) ?? [];
      list.push(e.classId);
      baseClassIdsByStudent.set(e.studentId, list);
    }

    const mappedOverrides = mapEnrollmentOverrideRows(
      enrollmentOverrideRows,
      classNameById
    );
    const overridesByStudent = groupOverridesByStudent(mappedOverrides);

    const resolvedClassesByStudent = new Map<
      number,
      ReturnType<typeof resolveStudentClassesOnDate>
    >();
    const upcomingOverrideCountByStudent = new Map<number, number>();
    for (const s of studentRows) {
      const stOverrides = overridesByStudent.get(s.id) ?? [];
      const resolved = resolveStudentClassesOnDate(
        baseClassIdsByStudent.get(s.id) ?? [],
        stOverrides,
        todayIso
      );
      resolvedClassesByStudent.set(s.id, resolved);

      let upcoming = 0;
      for (const ov of stOverrides) {
        if (getEnrollmentOverrideStatus(ov, todayIso) === "upcoming") {
          upcoming += 1;
        }
      }
      upcomingOverrideCountByStudent.set(s.id, upcoming);

      if (activeStudentIds.has(s.id)) {
        for (const cid of resolved.effectiveClassIds) {
          classEnrollmentCount.set(cid, (classEnrollmentCount.get(cid) ?? 0) + 1);
        }
      }
    }

    const sessionById = new Map<number, (typeof sessionRows)[number]>();
    for (const s of sessionRows) {
      sessionById.set(s.id, s);
      if (s.classId !== null) {
        classSessionCount.set(s.classId, (classSessionCount.get(s.classId) ?? 0) + 1);
      }
    }
    const uscfLiveByStudent = new Map<number, RatingRow[]>();
    const uscfOfficialActiveByStudent = new Map<number, RatingRow[]>();
    const upcomingUscfOfficialByStudent = new Map<number, RatingRow>();
    const chessComByStudent = new Map<number, RatingRow[]>();

    for (const r of ratingRows) {
      if (r.source === "USCF") {
        const list = uscfLiveByStudent.get(r.studentId) ?? [];
        list.push(r);
        uscfLiveByStudent.set(r.studentId, list);
      } else if (r.source === "USCF Official") {
        if (r.supplementDate === null || r.supplementDate <= todayIso) {
          const list = uscfOfficialActiveByStudent.get(r.studentId) ?? [];
          list.push(r);
          uscfOfficialActiveByStudent.set(r.studentId, list);
        } else {
          const prev = upcomingUscfOfficialByStudent.get(r.studentId);
          if (
            !prev ||
            (prev.supplementDate !== null && r.supplementDate < prev.supplementDate)
          ) {
            upcomingUscfOfficialByStudent.set(r.studentId, r);
          }
        }
      } else if (r.source === "chess.com") {
        const list = chessComByStudent.get(r.studentId) ?? [];
        list.push(r);
        chessComByStudent.set(r.studentId, list);
      }
    }

    for (const list of uscfOfficialActiveByStudent.values()) {
      list.sort((a, b) => {
        const suppCmp = (b.supplementDate ?? "").localeCompare(
          a.supplementDate ?? ""
        );
        if (suppCmp !== 0) return suppCmp;
        const timeCmp = b.recordedAt.getTime() - a.recordedAt.getTime();
        if (timeCmp !== 0) return timeCmp;
        return b.id - a.id;
      });
    }

    const latestStandingByStudent = new Map<number, StandingDto>();
    for (const st of standingRows) {
      if (!latestStandingByStudent.has(st.studentId)) {
        latestStandingByStudent.set(st.studentId, {
          id: st.id,
          studentId: st.studentId,
          type: st.type,
          datetime: st.datetime.toISOString(),
          ranking: st.ranking,
        });
      }
    }

    const sessionCountByStudent = new Map<number, number>();
    const lastSessionByStudent = new Map<number, Date>();
    for (const ss of sessionStudentRows) {
      const sess = sessionById.get(ss.sessionId);
      if (!sess) continue;
      sessionCountByStudent.set(
        ss.studentId,
        (sessionCountByStudent.get(ss.studentId) ?? 0) + 1
      );
      const prev = lastSessionByStudent.get(ss.studentId);
      if (!prev || sess.datetime.getTime() > prev.getTime()) {
        lastSessionByStudent.set(ss.studentId, sess.datetime);
      }
    }

    const classDtos: ClassDto[] = classRows.map((c) => ({
      id: c.id,
      name: c.name,
      type: c.type,
      location: c.location as ClassLocation,
      capacity: c.capacity,
      duration: c.duration,
      schedules: schedulesByClass.get(c.id) ?? [],
      enrolledCount: classEnrollmentCount.get(c.id) ?? 0,
      sessionCount: classSessionCount.get(c.id) ?? 0,
      createdAt: c.createdAt.toISOString(),
    }));

    let femaleCount = 0;
    let maleCount = 0;
    let uscfRatingSum = 0;
    let uscfRatedCount = 0;
    let uscfGainers = 0;
    let uscfDecliners = 0;

    const studentDtos: StudentSummaryDto[] = studentRows.map((s) => {
      const resolved = resolvedClassesByStudent.get(s.id) ?? {
        effectiveClassIds: [],
        tempClassIds: [],
        activeOverrides: [],
      };
      const cIds = resolved.effectiveClassIds;
      const enrolledRefs: RefItem[] = cIds
        .map((cid) => classById.get(cid))
        .filter((c): c is NonNullable<typeof c> => Boolean(c))
        .map((c) => ({ id: c.id, name: c.name }));
      const baseRefs: RefItem[] = (baseClassIdsByStudent.get(s.id) ?? [])
        .map((cid) => classById.get(cid))
        .filter((c): c is NonNullable<typeof c> => Boolean(c))
        .map((c) => ({ id: c.id, name: c.name }))
        .sort((a, b) => a.name.localeCompare(b.name));
      const activeAndUpcomingOverrides = (
        overridesByStudent.get(s.id) ?? []
      ).filter((ov) => ov.endDate >= todayIso);
      const validTempClassIds = resolved.tempClassIds.filter((cid) =>
        classById.has(cid)
      );

      const lastSession = lastSessionByStudent.get(s.id) ?? null;

      const uscfLiveList = uscfLiveByStudent.get(s.id) ?? [];
      const latestCurrent = uscfLiveList[0] ?? null;
      const prevCurrent = uscfLiveList[1] ?? null;
      const currentDelta =
        latestCurrent && prevCurrent
          ? latestCurrent.rating - prevCurrent.rating
          : null;

      const officialList = uscfOfficialActiveByStudent.get(s.id) ?? [];
      const latestOfficial = officialList[0] ?? null;
      const prevOfficial = officialList[1] ?? null;
      const officialDelta =
        latestOfficial && prevOfficial
          ? latestOfficial.rating - prevOfficial.rating
          : null;

      const upcomingOfficial = upcomingUscfOfficialByStudent.get(s.id) ?? null;
      const upcomingDelta =
        upcomingOfficial && latestOfficial
          ? upcomingOfficial.rating - latestOfficial.rating
          : null;

      const chessComList = chessComByStudent.get(s.id) ?? [];
      const latestChessCom = chessComList[0] ?? null;
      const prevChessCom = chessComList[1] ?? null;
      const chessComDelta =
        latestChessCom && prevChessCom
          ? latestChessCom.rating - prevChessCom.rating
          : null;

      const gender = (s.gender as StudentGender | null) ?? null;
      const primaryUscfRating =
        latestCurrent?.rating ?? latestOfficial?.rating ?? null;
      const primaryUscfDelta = currentDelta ?? officialDelta;

      if (s.isActive) {
        if (gender === "female") femaleCount++;
        else if (gender === "male") maleCount++;

        if (primaryUscfRating !== null) {
          uscfRatingSum += primaryUscfRating;
          uscfRatedCount++;
        }

        if (primaryUscfDelta !== null) {
          if (primaryUscfDelta > 0) uscfGainers++;
          else if (primaryUscfDelta < 0) uscfDecliners++;
        }
      }

      return {
        id: s.id,
        name: s.name,
        gender,
        isActive: s.isActive,
        uscfId: s.uscfId,
        chessComId: s.chessComId,
        uscfSyncedAt: s.uscfSyncedAt ? s.uscfSyncedAt.toISOString() : null,
        chessComSyncedAt: s.chessComSyncedAt
          ? s.chessComSyncedAt.toISOString()
          : null,
        uscfSyncError: s.uscfSyncError ?? null,
        chessComSyncError: s.chessComSyncError ?? null,
        uscfLastEventDate: s.uscfLastEventDate ?? null,
        startDate: s.startDate,
        startingRating: s.startingRating ?? null,
        birthday: s.birthday,
        grade: s.grade ?? null,
        city: s.city ?? null,
        classIds: enrolledRefs.map((r) => r.id),
        classes: enrolledRefs,
        baseClassIds: baseRefs.map((r) => r.id),
        baseClasses: baseRefs,
        tempClassIds: validTempClassIds,
        activeOverrideCount: resolved.activeOverrides.length,
        upcomingOverrideCount: upcomingOverrideCountByStudent.get(s.id) ?? 0,
        enrollmentOverrides: activeAndUpcomingOverrides,
        latestUscfRating: primaryUscfRating,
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
        latestStanding: latestStandingByStudent.get(s.id) ?? null,
        sessionCount: sessionCountByStudent.get(s.id) ?? 0,
        lastSessionAt: lastSession ? lastSession.toISOString() : null,
        createdAt: s.createdAt.toISOString(),
      };
    });

    return {
      dbStatus: { status: "connected", schemaReady: true },
      students: studentDtos,
      classes: classDtos,
      stats: {
        totalStudents: activeStudentIds.size,
        femaleCount,
        maleCount,
        activeClasses: classDtos.length,
        avgUscfLive:
          uscfRatedCount > 0
            ? Math.round(uscfRatingSum / uscfRatedCount)
            : null,
        uscfRatedCount,
        uscfGainers,
        uscfDecliners,
      },
    };
  } catch (err) {
    return {
      dbStatus: toDbStatusFromError(err),
      students: [],
      classes: [],
      stats: emptyStats,
    };
  }
}

function buildHouseholdOptions(
  householdRows: { id: number; parentNames: string[] }[],
  studentRows: {
    id: number;
    name: string;
    isActive: boolean;
    householdId: number | null;
  }[]
): HouseholdOptionDto[] {
  const studentsByHh = new Map<number, StudentOptionItem[]>();
  for (const hh of householdRows) {
    studentsByHh.set(hh.id, []);
  }
  for (const st of studentRows) {
    if (st.householdId === null) continue;
    const list = studentsByHh.get(st.householdId);
    if (!list) continue;
    list.push({ id: st.id, name: st.name, isActive: st.isActive });
  }
  for (const list of studentsByHh.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name));
  }
  return householdRows
    .map((hh) => {
      const hhStudents = studentsByHh.get(hh.id) ?? [];
      return {
        id: hh.id,
        parentNames: hh.parentNames,
        label: formatHouseholdLabel(
          hh.parentNames,
          hhStudents.map((s) => s.name)
        ),
        students: hhStudents,
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

export async function getHouseholdsList(): Promise<HouseholdOptionDto[]> {
  const db = getDb();
  const [householdRows, studentRows] = await Promise.all([
    db
      .select({ id: households.id, parentNames: households.parentNames })
      .from(households),
    db
      .select({
        id: students.id,
        name: students.name,
        isActive: students.isActive,
        householdId: students.householdId,
      })
      .from(students),
  ]);
  return buildHouseholdOptions(householdRows, studentRows);
}

export async function getStudentDetail(id: number): Promise<{
  dbStatus: DatabaseStatus;
  student: StudentDetailDto | null;
}> {
  if (!isDatabaseConfigured()) {
    return { dbStatus: unconfiguredStatus(), student: null };
  }

  try {
    const db = getDb();
    const [student] = await db.select().from(students).where(eq(students.id, id));
    if (!student) {
      return { dbStatus: { status: "connected", schemaReady: true }, student: null };
    }

    const [
      allClassRows,
      scheduleRows,
      allEnrollments,
      allEnrollmentOverrideRows,
      allSessionRows,
      allSessionStudents,
      studentRatings,
      studentStandings,
      householdPayments,
      allStudents,
      allHouseholdRows,
    ] = await Promise.all([
      db.select().from(classes).orderBy(classes.name, classes.id),
      db.select().from(classSchedules),
      db.select().from(studentClasses),
      db
        .select()
        .from(enrollmentOverrides)
        .orderBy(
          asc(enrollmentOverrides.startDate),
          asc(enrollmentOverrides.endDate),
          asc(enrollmentOverrides.id)
        ),
      db.select().from(sessions).orderBy(desc(sessions.datetime), desc(sessions.id)),
      db.select().from(sessionStudents),
      db
        .select()
        .from(ratings)
        .where(eq(ratings.studentId, id))
        .orderBy(desc(ratings.recordedAt), desc(ratings.id)),
      db
        .select()
        .from(standings)
        .where(eq(standings.studentId, id))
        .orderBy(desc(standings.datetime), asc(standings.ranking), desc(standings.id)),
      student.householdId !== null
        ? db
            .select()
            .from(payments)
            .where(eq(payments.householdId, student.householdId))
            .orderBy(desc(payments.datetime), desc(payments.id))
        : Promise.resolve([]),
      db
        .select({
          id: students.id,
          name: students.name,
          isActive: students.isActive,
          city: students.city,
          householdId: students.householdId,
        })
        .from(students),
      db
        .select({
          id: households.id,
          parentNames: households.parentNames,
        })
        .from(households),
    ]);

    const schedulesByClass = groupSchedulesByClass(scheduleRows);
    const classNameById = new Map(allClassRows.map((c) => [c.id, c.name]));
    const todayIso = getCurrentPacificTime().date;

    const activeStudentIds = new Set(
      allStudents.filter((st) => st.isActive).map((st) => st.id)
    );
    const baseClassIdsByStudent = new Map<number, number[]>();
    const studentBaseClassIds = new Set<number>();
    for (const e of allEnrollments) {
      const list = baseClassIdsByStudent.get(e.studentId) ?? [];
      list.push(e.classId);
      baseClassIdsByStudent.set(e.studentId, list);
      if (e.studentId === id) {
        studentBaseClassIds.add(e.classId);
      }
    }

    const mappedOverrides = mapEnrollmentOverrideRows(
      allEnrollmentOverrideRows,
      classNameById
    );
    const overridesByStudent = groupOverridesByStudent(mappedOverrides);
    const classEnrollCount = new Map<number, number>();
    for (const st of allStudents) {
      if (!activeStudentIds.has(st.id)) continue;
      const resolved = resolveStudentClassesOnDate(
        baseClassIdsByStudent.get(st.id) ?? [],
        overridesByStudent.get(st.id) ?? [],
        todayIso
      );
      for (const cid of resolved.effectiveClassIds) {
        classEnrollCount.set(cid, (classEnrollCount.get(cid) ?? 0) + 1);
      }
    }

    const studentOverrides = overridesByStudent.get(id) ?? [];
    const studentResolvedToday = resolveStudentClassesOnDate(
      studentBaseClassIds,
      studentOverrides,
      todayIso
    );
    const studentEffectiveClassIds = new Set(
      studentResolvedToday.effectiveClassIds
    );

    const classSessionCount = new Map<number, number>();
    for (const s of allSessionRows) {
      if (s.classId !== null) {
        classSessionCount.set(s.classId, (classSessionCount.get(s.classId) ?? 0) + 1);
      }
    }

    const allClassDtos: ClassDto[] = allClassRows.map((c) => ({
      id: c.id,
      name: c.name,
      type: c.type,
      location: c.location as ClassLocation,
      capacity: c.capacity,
      duration: c.duration,
      schedules: schedulesByClass.get(c.id) ?? [],
      enrolledCount: classEnrollCount.get(c.id) ?? 0,
      sessionCount: classSessionCount.get(c.id) ?? 0,
      createdAt: c.createdAt.toISOString(),
    }));

    const classById = new Map<number, ClassDto>();
    for (const c of allClassDtos) {
      classById.set(c.id, c);
    }

    const studentNameById = new Map<number, string>();
    for (const st of allStudents) {
      studentNameById.set(st.id, st.name);
    }

    const attendedSessionIds = new Set<number>();
    const studentIdsBySession = new Map<number, number[]>();
    for (const ss of allSessionStudents) {
      const list = studentIdsBySession.get(ss.sessionId) ?? [];
      list.push(ss.studentId);
      studentIdsBySession.set(ss.sessionId, list);
      if (ss.studentId === id) {
        attendedSessionIds.add(ss.sessionId);
      }
    }

    const sessionDtos: SessionDto[] = allSessionRows
      .filter((s) => attendedSessionIds.has(s.id))
      .map((s) => {
        const cls = s.classId !== null ? classById.get(s.classId) : undefined;
        const sIds = studentIdsBySession.get(s.id) ?? [];
        const attendees: RefItem[] = sIds
          .map((sid) => {
            const name = studentNameById.get(sid);
            return name ? { id: sid, name } : null;
          })
          .filter((x): x is RefItem => x !== null)
          .sort((a, b) => a.name.localeCompare(b.name));

        const durationOverride = s.duration ?? null;
        const effectiveDuration = getEffectiveSessionDuration(
          durationOverride,
          cls?.duration
        );
        const priceOverride =
          s.pricePerStudent !== null && s.pricePerStudent !== undefined
            ? Number(s.pricePerStudent)
            : null;
        const effectiveRate = getEffectiveSessionRate(
          attendees.length,
          priceOverride,
          effectiveDuration
        );

        return {
          id: s.id,
          classId: s.classId,
          className: s.className ?? cls?.name ?? null,
          classType: cls?.type ?? null,
          classLocation: cls?.location ?? null,
          classDuration: cls?.duration ?? null,
          classScheduleId: s.classScheduleId ?? null,
          scheduleOverrideId: s.scheduleOverrideId ?? null,
          title: s.title ?? null,
          durationOverride,
          effectiveDuration,
          studentIds: attendees.map((a) => a.id),
          students: attendees,
          datetime: s.datetime.toISOString(),
          pricePerStudentOverride: priceOverride,
          effectiveRatePerStudent: effectiveRate,
        };
      });

    const ratingDtos: RatingDto[] = studentRatings.map(toRatingDto);

    const standingDtos: StandingDto[] = studentStandings.map((st) => ({
      id: st.id,
      studentId: st.studentId,
      type: st.type,
      datetime: st.datetime.toISOString(),
      ranking: st.ranking,
    }));

    const allHouseholds = buildHouseholdOptions(allHouseholdRows, allStudents);
    const household =
      student.householdId !== null
        ? (allHouseholds.find((h) => h.id === student.householdId) ?? null)
        : null;
    const householdStudentIds = new Set(
      household ? household.students.map((s) => s.id) : [id]
    );

    let totalChargedCents = 0;
    for (const s of allSessionRows) {
      const sIds = studentIdsBySession.get(s.id) ?? [];
      let householdAttendeeCount = 0;
      for (const sid of sIds) {
        if (householdStudentIds.has(sid)) {
          householdAttendeeCount += 1;
        }
      }
      if (householdAttendeeCount === 0) continue;
      const cls = s.classId !== null ? classById.get(s.classId) : undefined;
      const effectiveDuration = getEffectiveSessionDuration(
        s.duration ?? null,
        cls?.duration
      );
      const priceOverride =
        s.pricePerStudent !== null && s.pricePerStudent !== undefined
          ? Number(s.pricePerStudent)
          : null;
      const effectiveRate = getEffectiveSessionRate(
        sIds.length,
        priceOverride,
        effectiveDuration
      );
      totalChargedCents += toCents(effectiveRate) * householdAttendeeCount;
    }

    let totalPaidCents = 0;
    const householdLabel = household?.label ?? "";
    const paymentDtos: PaymentDto[] = householdPayments.map((p) => {
      const amount = Number(p.amount);
      if (Number.isFinite(amount)) {
        totalPaidCents += toCents(amount);
      }
      return {
        id: p.id,
        householdId: p.householdId,
        householdLabel: householdLabel || `Household #${p.householdId}`,
        payerName: p.payerName ?? null,
        datetime: p.datetime.toISOString(),
        amount,
        source: p.source as PaymentSource,
        note: p.note ?? null,
      };
    });

    const enrolledClasses = allClassDtos.filter((c) =>
      studentEffectiveClassIds.has(c.id)
    );
    const baseClasses = allClassDtos.filter((c) =>
      studentBaseClassIds.has(c.id)
    );
    const validTempClassIds = studentResolvedToday.tempClassIds.filter((cid) =>
      classById.has(cid)
    );

    const existingCities = pickCanonicalCities(allStudents.map((st) => st.city));
    const studentTotalChargedCents = sessionDtos.reduce(
      (sum, s) => sum + toCents(s.effectiveRatePerStudent),
      0
    );

    return {
      dbStatus: { status: "connected", schemaReady: true },
      student: {
        id: student.id,
        name: student.name,
        gender: (student.gender as StudentGender | null) ?? null,
        isActive: student.isActive,
        uscfId: student.uscfId,
        chessComId: student.chessComId,
        uscfSyncedAt: student.uscfSyncedAt
          ? student.uscfSyncedAt.toISOString()
          : null,
        chessComSyncedAt: student.chessComSyncedAt
          ? student.chessComSyncedAt.toISOString()
          : null,
        uscfSyncError: student.uscfSyncError ?? null,
        chessComSyncError: student.chessComSyncError ?? null,
        uscfLastEventDate: student.uscfLastEventDate ?? null,
        startDate: student.startDate,
        startingRating: student.startingRating ?? null,
        birthday: student.birthday,
        grade: student.grade ?? null,
        city: student.city ?? null,
        existingCities,
        classIds: enrolledClasses.map((c) => c.id),
        classes: enrolledClasses,
        baseClassIds: baseClasses.map((c) => c.id),
        baseClasses,
        tempClassIds: validTempClassIds,
        enrollmentOverrides: studentOverrides,
        allClasses: allClassDtos,
        ratings: ratingDtos,
        standings: standingDtos,
        sessions: sessionDtos,
        householdId: student.householdId ?? null,
        household,
        allHouseholds,
        payments: paymentDtos,
        studentTotalCharged: fromCents(studentTotalChargedCents),
        totalPaid: fromCents(totalPaidCents),
        totalCharged: fromCents(totalChargedCents),
        currentBalance: fromCents(totalPaidCents - totalChargedCents),
        createdAt: student.createdAt.toISOString(),
      },
    };
  } catch (err) {
    return {
      dbStatus: toDbStatusFromError(err),
      student: null,
    };
  }
}

export async function getClassesWithEnrollment(): Promise<{
  dbStatus: DatabaseStatus;
  classes: ClassDto[];
}> {
  if (!isDatabaseConfigured()) {
    return { dbStatus: unconfiguredStatus(), classes: [] };
  }

  try {
    const db = getDb();
    const todayIso = getCurrentPacificTime().date;
    const [
      classRows,
      scheduleRows,
      enrollmentRows,
      enrollmentOverrideRows,
      sessionRows,
      activeStudents,
    ] = await Promise.all([
      db.select().from(classes).orderBy(classes.name, classes.id),
      db.select().from(classSchedules),
      db.select().from(studentClasses),
      db
        .select()
        .from(enrollmentOverrides)
        .where(
          and(
            lte(enrollmentOverrides.startDate, todayIso),
            gte(enrollmentOverrides.endDate, todayIso)
          )
        ),
      db.select({ id: sessions.id, classId: sessions.classId }).from(sessions),
      db
        .select({ id: students.id })
        .from(students)
        .where(eq(students.isActive, true)),
    ]);

    const schedulesByClass = groupSchedulesByClass(scheduleRows);
    const activeStudentIds = new Set(activeStudents.map((st) => st.id));
    const classNameById = new Map(classRows.map((c) => [c.id, c.name]));

    const baseClassIdsByStudent = new Map<number, number[]>();
    for (const e of enrollmentRows) {
      const list = baseClassIdsByStudent.get(e.studentId) ?? [];
      list.push(e.classId);
      baseClassIdsByStudent.set(e.studentId, list);
    }
    const overridesByStudent = groupOverridesByStudent(
      mapEnrollmentOverrideRows(enrollmentOverrideRows, classNameById)
    );

    const enrollCount = new Map<number, number>();
    for (const studentId of activeStudentIds) {
      const resolved = resolveStudentClassesOnDate(
        baseClassIdsByStudent.get(studentId) ?? [],
        overridesByStudent.get(studentId) ?? [],
        todayIso
      );
      for (const cid of resolved.effectiveClassIds) {
        enrollCount.set(cid, (enrollCount.get(cid) ?? 0) + 1);
      }
    }

    const sessCount = new Map<number, number>();
    for (const s of sessionRows) {
      if (s.classId !== null) {
        sessCount.set(s.classId, (sessCount.get(s.classId) ?? 0) + 1);
      }
    }

    return {
      dbStatus: { status: "connected", schemaReady: true },
      classes: classRows.map((c) => ({
        id: c.id,
        name: c.name,
        type: c.type,
        location: c.location as ClassLocation,
        capacity: c.capacity,
        duration: c.duration,
        schedules: schedulesByClass.get(c.id) ?? [],
        enrolledCount: enrollCount.get(c.id) ?? 0,
        sessionCount: sessCount.get(c.id) ?? 0,
        createdAt: c.createdAt.toISOString(),
      })),
    };
  } catch (err) {
    return {
      dbStatus: toDbStatusFromError(err),
      classes: [],
    };
  }
}

export async function getSessionsList(): Promise<{
  dbStatus: DatabaseStatus;
  sessions: SessionDto[];
  classes: ClassDto[];
  students: { id: number; name: string; isActive: boolean; classIds: number[] }[];
  enrollmentOverrides: EnrollmentOverrideDto[];
}> {
  if (!isDatabaseConfigured()) {
    return {
      dbStatus: unconfiguredStatus(),
      sessions: [],
      classes: [],
      students: [],
      enrollmentOverrides: [],
    };
  }

  try {
    const db = getDb();
    const todayIso = getCurrentPacificTime().date;
    const [
      sessionRows,
      sessionStudentRows,
      classRows,
      scheduleRows,
      studentRows,
      enrollmentRows,
      enrollmentOverrideRows,
    ] = await Promise.all([
      db.select().from(sessions).orderBy(desc(sessions.datetime), desc(sessions.id)),
      db.select().from(sessionStudents),
      db.select().from(classes).orderBy(classes.name, classes.id),
      db.select().from(classSchedules),
      db
        .select({
          id: students.id,
          name: students.name,
          isActive: students.isActive,
        })
        .from(students)
        .orderBy(students.name, students.id),
      db.select().from(studentClasses),
      db
        .select()
        .from(enrollmentOverrides)
        .orderBy(
          asc(enrollmentOverrides.startDate),
          asc(enrollmentOverrides.endDate),
          asc(enrollmentOverrides.id)
        ),
    ]);

    const schedulesByClass = groupSchedulesByClass(scheduleRows);
    const classNameById = new Map(classRows.map((c) => [c.id, c.name]));
    const activeStudentIds = new Set(
      studentRows.filter((st) => st.isActive).map((st) => st.id)
    );

    const classIdsByStudent = new Map<number, number[]>();
    for (const e of enrollmentRows) {
      const list = classIdsByStudent.get(e.studentId) ?? [];
      list.push(e.classId);
      classIdsByStudent.set(e.studentId, list);
    }

    const mappedOverrides = mapEnrollmentOverrideRows(
      enrollmentOverrideRows,
      classNameById
    );
    const overridesByStudent = groupOverridesByStudent(mappedOverrides);
    const enrollCount = new Map<number, number>();
    for (const studentId of activeStudentIds) {
      const resolved = resolveStudentClassesOnDate(
        classIdsByStudent.get(studentId) ?? [],
        overridesByStudent.get(studentId) ?? [],
        todayIso
      );
      for (const cid of resolved.effectiveClassIds) {
        enrollCount.set(cid, (enrollCount.get(cid) ?? 0) + 1);
      }
    }

    const sessCountByClass = new Map<number, number>();
    for (const s of sessionRows) {
      if (s.classId !== null) {
        sessCountByClass.set(s.classId, (sessCountByClass.get(s.classId) ?? 0) + 1);
      }
    }

    const classDtos: ClassDto[] = classRows.map((c) => ({
      id: c.id,
      name: c.name,
      type: c.type,
      location: c.location as ClassLocation,
      capacity: c.capacity,
      duration: c.duration,
      schedules: schedulesByClass.get(c.id) ?? [],
      enrolledCount: enrollCount.get(c.id) ?? 0,
      sessionCount: sessCountByClass.get(c.id) ?? 0,
      createdAt: c.createdAt.toISOString(),
    }));

    const classById = new Map<number, ClassDto>();
    for (const c of classDtos) {
      classById.set(c.id, c);
    }

    const studentById = new Map<number, string>();
    for (const st of studentRows) {
      studentById.set(st.id, st.name);
    }

    const studentIdsBySession = new Map<number, number[]>();
    for (const ss of sessionStudentRows) {
      const list = studentIdsBySession.get(ss.sessionId) ?? [];
      list.push(ss.studentId);
      studentIdsBySession.set(ss.sessionId, list);
    }

    const sessionDtos: SessionDto[] = sessionRows.map((s) => {
      const cls = s.classId !== null ? classById.get(s.classId) : undefined;
      const attendees: RefItem[] = (studentIdsBySession.get(s.id) ?? [])
        .map((sid) => {
          const name = studentById.get(sid);
          return name ? { id: sid, name } : null;
        })
        .filter((x): x is RefItem => x !== null)
        .sort((a, b) => a.name.localeCompare(b.name));

      const durationOverride = s.duration ?? null;
      const effectiveDuration = getEffectiveSessionDuration(
        durationOverride,
        cls?.duration
      );
      const priceOverride =
        s.pricePerStudent !== null && s.pricePerStudent !== undefined
          ? Number(s.pricePerStudent)
          : null;
      const effectiveRate = getEffectiveSessionRate(
        attendees.length,
        priceOverride,
        effectiveDuration
      );

      return {
        id: s.id,
        classId: s.classId,
        className: s.className ?? cls?.name ?? null,
        classType: cls?.type ?? null,
        classLocation: cls?.location ?? null,
        classDuration: cls?.duration ?? null,
        classScheduleId: s.classScheduleId ?? null,
        scheduleOverrideId: s.scheduleOverrideId ?? null,
        title: s.title ?? null,
        durationOverride,
        effectiveDuration,
        studentIds: attendees.map((a) => a.id),
        students: attendees,
        datetime: s.datetime.toISOString(),
        pricePerStudentOverride: priceOverride,
        effectiveRatePerStudent: effectiveRate,
      };
    });

    return {
      dbStatus: { status: "connected", schemaReady: true },
      sessions: sessionDtos,
      classes: classDtos,
      students: studentRows.map((st) => ({
        id: st.id,
        name: st.name,
        isActive: st.isActive,
        classIds: classIdsByStudent.get(st.id) ?? [],
      })),
      enrollmentOverrides: mappedOverrides,
    };
  } catch (err) {
    return {
      dbStatus: toDbStatusFromError(err),
      sessions: [],
      classes: [],
      students: [],
      enrollmentOverrides: [],
    };
  }
}

export async function getPaymentsList(): Promise<{
  dbStatus: DatabaseStatus;
  payments: PaymentDto[];
  households: HouseholdOptionDto[];
  summary: PaymentSummaryDto;
}> {
  const emptySummary: PaymentSummaryDto = {
    totalPaid: 0,
    paidThisMonth: 0,
    bySource: { paypal: 0, zelle: 0, cash: 0 },
  };

  if (!isDatabaseConfigured()) {
    return {
      dbStatus: unconfiguredStatus(),
      payments: [],
      households: [],
      summary: emptySummary,
    };
  }

  try {
    const db = getDb();
    const [paymentRows, householdRows, studentRows] = await Promise.all([
      db.select().from(payments).orderBy(desc(payments.datetime), desc(payments.id)),
      db
        .select({ id: households.id, parentNames: households.parentNames })
        .from(households),
      db
        .select({
          id: students.id,
          name: students.name,
          isActive: students.isActive,
          householdId: students.householdId,
        })
        .from(students)
        .orderBy(students.name, students.id),
    ]);

    const householdOptions = buildHouseholdOptions(householdRows, studentRows);
    const labelByHhId = new Map<number, string>();
    for (const hh of householdOptions) {
      labelByHhId.set(hh.id, hh.label);
    }

    const paymentDtos: PaymentDto[] = paymentRows.map((p) => ({
      id: p.id,
      householdId: p.householdId,
      householdLabel: labelByHhId.get(p.householdId) ?? `Household #${p.householdId}`,
      payerName: p.payerName ?? null,
      datetime: p.datetime.toISOString(),
      amount: Number(p.amount),
      source: p.source as PaymentSource,
      note: p.note ?? null,
    }));

    return {
      dbStatus: { status: "connected", schemaReady: true },
      payments: paymentDtos,
      households: householdOptions,
      summary: buildPaymentSummary(paymentDtos),
    };
  } catch (err) {
    return {
      dbStatus: toDbStatusFromError(err),
      payments: [],
      households: [],
      summary: emptySummary,
    };
  }
}

export async function getPaymentsBookkeeping(
  requestedMonth?: string | null
): Promise<{
  dbStatus: DatabaseStatus;
  bookkeeping: PaymentsBookkeepingPayloadDto;
  payments: PaymentDto[];
  households: HouseholdOptionDto[];
  students: (StudentOptionItem & { householdId: number | null })[];
  summary: PaymentSummaryDto;
}> {
  const currentMonth = getCurrentYearMonthKey();
  const selectedMonth = isValidYearMonthKey(requestedMonth)
    ? requestedMonth
    : currentMonth;

  const emptySummary: PaymentSummaryDto = {
    totalPaid: 0,
    paidThisMonth: 0,
    bySource: { paypal: 0, zelle: 0, cash: 0 },
  };
  const emptyBookkeeping: PaymentsBookkeepingPayloadDto = {
    selectedMonth,
    currentMonth,
    householdRows: [],
    unassignedStudentRows: [],
    kpis: {
      earned: 0,
      collected: 0,
      totalOwed: 0,
      totalOverpaid: 0,
      owesCount: 0,
      overpaidCount: 0,
      settledActiveCount: 0,
      activeHouseholdCount: 0,
      unassignedOwedCount: 0,
      unassignedOwedTotal: 0,
      sessionCount: 0,
      attendanceCount: 0,
      bySource: { paypal: 0, zelle: 0, cash: 0 },
    },
    monthPayments: [],
    monthlyEarnings: [],
    yearlyEarnings: [],
  };

  if (!isDatabaseConfigured()) {
    return {
      dbStatus: unconfiguredStatus(),
      bookkeeping: emptyBookkeeping,
      payments: [],
      households: [],
      students: [],
      summary: emptySummary,
    };
  }

  try {
    const db = getDb();
    const [
      householdRows,
      studentRows,
      classRows,
      sessionRows,
      attendanceRows,
      paymentRows,
    ] = await Promise.all([
      db
        .select({ id: households.id, parentNames: households.parentNames })
        .from(households),
      db
        .select({
          id: students.id,
          name: students.name,
          isActive: students.isActive,
          householdId: students.householdId,
        })
        .from(students)
        .orderBy(students.name, students.id),
      db
        .select({
          id: classes.id,
          name: classes.name,
          location: classes.location,
          duration: classes.duration,
        })
        .from(classes),
      db.select().from(sessions),
      db.select().from(sessionStudents),
      db
        .select()
        .from(payments)
        .orderBy(desc(payments.datetime), desc(payments.id)),
    ]);

    const householdOptions = buildHouseholdOptions(householdRows, studentRows);
    const labelByHhId = new Map<number, string>();
    for (const hh of householdOptions) {
      labelByHhId.set(hh.id, hh.label);
    }

    const allPaymentDtos: PaymentDto[] = paymentRows.map((p) => ({
      id: p.id,
      householdId: p.householdId,
      householdLabel: labelByHhId.get(p.householdId) ?? `Household #${p.householdId}`,
      payerName: p.payerName ?? null,
      datetime: p.datetime.toISOString(),
      amount: Number(p.amount),
      source: p.source as PaymentSource,
      note: p.note ?? null,
    }));

    const bookkeeping = computeMonthlyBookkeeping({
      selectedMonth,
      currentMonth,
      households: householdRows,
      students: studentRows,
      classes: classRows.map((c) => ({
        id: c.id,
        name: c.name,
        location: c.location as ClassLocation,
        duration: c.duration,
      })),
      sessions: sessionRows.map((s) => ({
        id: s.id,
        classId: s.classId,
        className: s.className ?? null,
        title: s.title ?? null,
        datetime: s.datetime,
        duration: s.duration ?? null,
        pricePerStudent:
          s.pricePerStudent !== null && s.pricePerStudent !== undefined
            ? Number(s.pricePerStudent)
            : null,
      })),
      sessionAttendances: attendanceRows,
      payments: paymentRows.map((p) => ({
        id: p.id,
        householdId: p.householdId,
        payerName: p.payerName ?? null,
        datetime: p.datetime,
        amount: Number(p.amount),
        source: p.source as PaymentSource,
        note: p.note ?? null,
      })),
    });

    return {
      dbStatus: { status: "connected", schemaReady: true },
      bookkeeping,
      payments: allPaymentDtos,
      households: householdOptions,
      students: studentRows,
      summary: buildPaymentSummary(allPaymentDtos),
    };
  } catch (err) {
    return {
      dbStatus: toDbStatusFromError(err),
      bookkeeping: emptyBookkeeping,
      payments: [],
      households: [],
      students: [],
      summary: emptySummary,
    };
  }
}

export async function getRatingsList(studentId?: number): Promise<RatingDto[]> {
  const db = getDb();
  const query = db
    .select()
    .from(ratings)
    .orderBy(desc(ratings.recordedAt), desc(ratings.id));
  const rows =
    studentId !== undefined
      ? await query.where(eq(ratings.studentId, studentId))
      : await query;

  return rows.map(toRatingDto);
}

export async function getStandingsList(studentId?: number): Promise<StandingDto[]> {
  const db = getDb();
  const query = db
    .select()
    .from(standings)
    .orderBy(desc(standings.datetime), desc(standings.id));
  const rows =
    studentId !== undefined
      ? await query.where(eq(standings.studentId, studentId))
      : await query;

  return rows.map((st) => ({
    id: st.id,
    studentId: st.studentId,
    type: st.type,
    datetime: st.datetime.toISOString(),
    ranking: st.ranking,
  }));
}

export async function verifyExistingClassIds(classIds: number[]): Promise<number[]> {
  if (classIds.length === 0) return [];
  const db = getDb();
  const rows = await db
    .select({ id: classes.id })
    .from(classes)
    .where(inArray(classes.id, classIds));
  return rows.map((r) => r.id);
}

export async function verifyExistingStudentIds(studentIds: number[]): Promise<number[]> {
  if (studentIds.length === 0) return [];
  const db = getDb();
  const rows = await db
    .select({ id: students.id })
    .from(students)
    .where(inArray(students.id, studentIds));
  return rows.map((r) => r.id);
}

export async function getAvailabilityRulesList(): Promise<AvailabilityRuleDto[]> {
  const db = getDb();
  const rows = await db
    .select({
      id: availabilityRules.id,
      dayOfWeek: availabilityRules.dayOfWeek,
      startTime: availabilityRules.startTime,
      endTime: availabilityRules.endTime,
    })
    .from(availabilityRules)
    .orderBy(asc(availabilityRules.dayOfWeek), asc(availabilityRules.startTime));
  return rows;
}

export async function getWeekCalendarData(weekParam?: string): Promise<{
  dbStatus: DatabaseStatus;
  calendar: WeekCalendarDto;
  classes: ClassDto[];
  students: CalendarStudentOption[];
  availabilityRules: AvailabilityRuleDto[];
}> {
  const nowPacific = getCurrentPacificTime();
  const todayDate = nowPacific.date;
  const nowMinutesFromMidnight = nowPacific.minutesFromMidnight;
  const anchorDate = isValidIsoDate(weekParam) ? weekParam : todayDate;
  const weekStart = getPacificWeekStart(anchorDate);
  const weekEnd = addDaysToIsoDate(weekStart, 6);

  const emptyCalendar = resolveWeekCalendar({
    weekStart,
    todayDate,
    nowMinutesFromMidnight,
    classes: [],
    students: [],
    scheduleOverrides: [],
    availabilityRules: [],
    availabilityOverrides: [],
    sessions: [],
  });

  if (!isDatabaseConfigured()) {
    return {
      dbStatus: unconfiguredStatus(),
      calendar: emptyCalendar,
      classes: [],
      students: [],
      availabilityRules: [],
    };
  }

  try {
    const db = getDb();
    const weekStartUtc = new Date(pacificDateTimeToIso(weekStart, "00:00"));
    const weekEndExclusiveUtc = new Date(
      pacificDateTimeToIso(addDaysToIsoDate(weekEnd, 1), "00:00")
    );
    const overrideRangeStart = weekStart < todayDate ? weekStart : todayDate;
    const overrideRangeEnd = weekEnd > todayDate ? weekEnd : todayDate;

    const [
      classRows,
      scheduleRows,
      enrollmentRows,
      enrollmentOverrideRows,
      sessionCountRows,
      weekSessionRows,
      studentRows,
      ruleRows,
      availOverrideRows,
      schedOverrideRows,
    ] = await Promise.all([
      db.select().from(classes).orderBy(classes.name, classes.id),
      db.select().from(classSchedules),
      db.select().from(studentClasses),
      db
        .select()
        .from(enrollmentOverrides)
        .where(
          and(
            lte(enrollmentOverrides.startDate, overrideRangeEnd),
            gte(enrollmentOverrides.endDate, overrideRangeStart)
          )
        )
        .orderBy(
          asc(enrollmentOverrides.startDate),
          asc(enrollmentOverrides.endDate),
          asc(enrollmentOverrides.id)
        ),
      db
        .select({
          classId: sessions.classId,
          cnt: sql<number>`count(*)::int`,
        })
        .from(sessions)
        .where(sql`${sessions.classId} IS NOT NULL`)
        .groupBy(sessions.classId),
      db
        .select()
        .from(sessions)
        .where(
          and(
            gte(sessions.datetime, weekStartUtc),
            lt(sessions.datetime, weekEndExclusiveUtc)
          )
        ),
      db
        .select({
          id: students.id,
          name: students.name,
          isActive: students.isActive,
        })
        .from(students)
        .orderBy(students.name, students.id),
      db
        .select({
          id: availabilityRules.id,
          dayOfWeek: availabilityRules.dayOfWeek,
          startTime: availabilityRules.startTime,
          endTime: availabilityRules.endTime,
        })
        .from(availabilityRules)
        .orderBy(asc(availabilityRules.dayOfWeek), asc(availabilityRules.startTime)),
      db
        .select()
        .from(availabilityOverrides)
        .where(
          and(
            gte(availabilityOverrides.date, weekStart),
            lte(availabilityOverrides.date, weekEnd)
          )
        )
        .orderBy(asc(availabilityOverrides.date), asc(availabilityOverrides.startTime)),
      db
        .select()
        .from(scheduleOverrides)
        .where(
          or(
            and(
              gte(scheduleOverrides.originalDate, weekStart),
              lte(scheduleOverrides.originalDate, weekEnd)
            ),
            and(
              gte(scheduleOverrides.targetDate, weekStart),
              lte(scheduleOverrides.targetDate, weekEnd)
            )
          )
        )
        .orderBy(asc(scheduleOverrides.id)),
    ]);

    const schedSeriesIds = Array.from(
      new Set(
        schedOverrideRows
          .map((o) => o.seriesId)
          .filter((sid): sid is string => Boolean(sid))
      )
    );
    const availSeriesIds = Array.from(
      new Set(
        availOverrideRows
          .map((o) => o.seriesId)
          .filter((sid): sid is string => Boolean(sid))
      )
    );
    const schedOverrideIds = schedOverrideRows.map((o) => o.id);

    const seriesCounts = new Map<string, number>();
    const availabilitySeriesCounts = new Map<string, number>();
    const sessionsById = new Map<number, (typeof weekSessionRows)[number]>();
    for (const s of weekSessionRows) {
      sessionsById.set(s.id, s);
    }

    await Promise.all([
      schedSeriesIds.length > 0
        ? db
            .select({
              seriesId: scheduleOverrides.seriesId,
              cnt: sql<number>`count(*)::int`,
            })
            .from(scheduleOverrides)
            .where(inArray(scheduleOverrides.seriesId, schedSeriesIds))
            .groupBy(scheduleOverrides.seriesId)
            .then((rows) => {
              for (const r of rows) {
                if (r.seriesId) seriesCounts.set(r.seriesId, r.cnt);
              }
            })
        : Promise.resolve(),
      availSeriesIds.length > 0
        ? db
            .select({
              seriesId: availabilityOverrides.seriesId,
              cnt: sql<number>`count(*)::int`,
            })
            .from(availabilityOverrides)
            .where(inArray(availabilityOverrides.seriesId, availSeriesIds))
            .groupBy(availabilityOverrides.seriesId)
            .then((rows) => {
              for (const r of rows) {
                if (r.seriesId) availabilitySeriesCounts.set(r.seriesId, r.cnt);
              }
            })
        : Promise.resolve(),
      schedOverrideIds.length > 0
        ? db
            .select()
            .from(sessions)
            .where(inArray(sessions.scheduleOverrideId, schedOverrideIds))
            .then((rows) => {
              for (const s of rows) {
                if (!sessionsById.has(s.id)) {
                  sessionsById.set(s.id, s);
                }
              }
            })
        : Promise.resolve(),
    ]);

    const mergedWeekSessions = Array.from(sessionsById.values());
    const weekSessionIds = mergedWeekSessions.map((s) => s.id);
    const weekSessionStudentRows =
      weekSessionIds.length > 0
        ? await db
            .select()
            .from(sessionStudents)
            .where(inArray(sessionStudents.sessionId, weekSessionIds))
        : [];

    const schedulesByClass = groupSchedulesByClass(scheduleRows);
    const classNameById = new Map(classRows.map((c) => [c.id, c.name]));
    const activeStudentIds = new Set(
      studentRows.filter((st) => st.isActive).map((st) => st.id)
    );
    const classIdsByStudent = new Map<number, number[]>();
    for (const e of enrollmentRows) {
      const list = classIdsByStudent.get(e.studentId) ?? [];
      list.push(e.classId);
      classIdsByStudent.set(e.studentId, list);
    }
    const mappedEnrollmentOverrides = mapEnrollmentOverrideRows(
      enrollmentOverrideRows,
      classNameById
    );
    const overridesByStudent = groupOverridesByStudent(
      mappedEnrollmentOverrides
    );
    const enrollCount = new Map<number, number>();
    for (const studentId of activeStudentIds) {
      const resolved = resolveStudentClassesOnDate(
        classIdsByStudent.get(studentId) ?? [],
        overridesByStudent.get(studentId) ?? [],
        todayDate
      );
      for (const cid of resolved.effectiveClassIds) {
        enrollCount.set(cid, (enrollCount.get(cid) ?? 0) + 1);
      }
    }
    const sessCount = new Map<number, number>();
    for (const r of sessionCountRows) {
      if (r.classId !== null) {
        sessCount.set(r.classId, r.cnt);
      }
    }

    const classDtos: ClassDto[] = classRows.map((c) => ({
      id: c.id,
      name: c.name,
      type: c.type,
      location: c.location as ClassLocation,
      capacity: c.capacity,
      duration: c.duration,
      schedules: schedulesByClass.get(c.id) ?? [],
      enrolledCount: enrollCount.get(c.id) ?? 0,
      sessionCount: sessCount.get(c.id) ?? 0,
      createdAt: c.createdAt.toISOString(),
    }));

    const classById = new Map<number, ClassDto>();
    for (const c of classDtos) {
      classById.set(c.id, c);
    }

    const studentNameById = new Map<number, string>();
    for (const st of studentRows) {
      studentNameById.set(st.id, st.name);
    }

    const studentIdsBySession = new Map<number, number[]>();
    for (const ss of weekSessionStudentRows) {
      const list = studentIdsBySession.get(ss.sessionId) ?? [];
      list.push(ss.studentId);
      studentIdsBySession.set(ss.sessionId, list);
    }

    const weekSessionMatchInputs: CalendarSessionMatchInput[] =
      mergedWeekSessions.map((s) => {
        const cls = s.classId !== null ? classById.get(s.classId) : undefined;
        const attendees: RefItem[] = (studentIdsBySession.get(s.id) ?? [])
          .map((sid) => {
            const name = studentNameById.get(sid);
            return name ? { id: sid, name } : null;
          })
          .filter((x): x is RefItem => x !== null)
          .sort((a, b) => a.name.localeCompare(b.name));

        const durationOverride = s.duration ?? null;
        const effectiveDuration = getEffectiveSessionDuration(
          durationOverride,
          cls?.duration
        );
        const priceOverride =
          s.pricePerStudent !== null && s.pricePerStudent !== undefined
            ? Number(s.pricePerStudent)
            : null;
        const effectiveRate = getEffectiveSessionRate(
          attendees.length,
          priceOverride,
          effectiveDuration
        );

        return {
          id: s.id,
          classId: s.classId,
          className: s.className ?? cls?.name ?? null,
          classScheduleId: s.classScheduleId ?? null,
          scheduleOverrideId: s.scheduleOverrideId ?? null,
          title: s.title ?? null,
          datetime: s.datetime.toISOString(),
          durationOverride,
          effectiveDuration,
          studentIds: attendees.map((a) => a.id),
          students: attendees,
          pricePerStudentOverride: priceOverride,
          effectiveRatePerStudent: effectiveRate,
        };
      });

    const scheduleOverrideDtos: ScheduleOverrideDto[] = schedOverrideRows.map(
      (o) => ({
        id: o.id,
        seriesId: o.seriesId,
        kind: o.kind as ScheduleOverrideKind,
        classId: o.classId,
        classScheduleId: o.classScheduleId,
        studentId: o.studentId,
        title: o.title,
        location: (o.location as ClassLocation | null) ?? null,
        originalDate: o.originalDate,
        targetDate: o.targetDate,
        targetStartTime: o.targetStartTime,
        duration: o.duration,
        note: o.note,
      })
    );

    const availabilityOverrideDtos: AvailabilityOverrideDto[] =
      availOverrideRows.map((o) => ({
        id: o.id,
        seriesId: o.seriesId,
        date: o.date,
        startTime: o.startTime,
        endTime: o.endTime,
        kind: o.kind as AvailabilityOverrideKind,
        note: o.note,
      }));

    const calendar = resolveWeekCalendar({
      weekStart,
      todayDate,
      nowMinutesFromMidnight,
      classes: classDtos,
      students: studentRows,
      baseEnrollments: enrollmentRows,
      enrollmentOverrides: mappedEnrollmentOverrides,
      scheduleOverrides: scheduleOverrideDtos,
      availabilityRules: ruleRows,
      availabilityOverrides: availabilityOverrideDtos,
      sessions: weekSessionMatchInputs,
      seriesCounts,
      availabilitySeriesCounts,
    });

    return {
      dbStatus: { status: "connected", schemaReady: true },
      calendar,
      classes: classDtos,
      students: studentRows.map((st) => ({
        id: st.id,
        name: st.name,
        isActive: st.isActive,
        classIds: classIdsByStudent.get(st.id) ?? [],
      })),
      availabilityRules: ruleRows,
    };
  } catch (err) {
    return {
      dbStatus: toDbStatusFromError(err),
      calendar: emptyCalendar,
      classes: [],
      students: [],
      availabilityRules: [],
    };
  }
}

export function getResendConfigStatus(): ResendConfigStatusDto {
  const configured = Boolean(process.env.RESEND_API_KEY?.trim());
  const receivingAddress = process.env.RESEND_RECEIVING_ADDRESS?.trim() || null;
  return { configured, receivingAddress };
}

export async function getPendingIncomingPaymentsData(): Promise<{
  pendingIncomingPayments: IncomingPaymentDto[];
  householdPayers: HouseholdPayerDto[];
  resendConfig: ResendConfigStatusDto;
}> {
  const resendConfig = getResendConfigStatus();
  if (!isDatabaseConfigured()) {
    return {
      pendingIncomingPayments: [],
      householdPayers: [],
      resendConfig,
    };
  }

  try {
    const db = getDb();
    const [pendingRows, payerRows, householdRows, studentRows, recentPaymentRows] =
      await Promise.all([
        db
          .select()
          .from(incomingPayments)
          .where(eq(incomingPayments.status, "pending"))
          .orderBy(desc(incomingPayments.paymentDatetime), desc(incomingPayments.id)),
        db
          .select()
          .from(householdPayers)
          .orderBy(asc(householdPayers.displayLabel), asc(householdPayers.id)),
        db
          .select({ id: households.id, parentNames: households.parentNames })
          .from(households),
        db
          .select({
            id: students.id,
            name: students.name,
            isActive: students.isActive,
            householdId: students.householdId,
          })
          .from(students),
        db
          .select()
          .from(payments)
          .orderBy(desc(payments.datetime), desc(payments.id))
          .limit(500),
      ]);

    const householdOptions = buildHouseholdOptions(householdRows, studentRows);
    const labelByHhId = new Map<number, string>();
    for (const hh of householdOptions) {
      labelByHhId.set(hh.id, hh.label);
    }

    const payerDtos: HouseholdPayerDto[] = payerRows.map((p) => ({
      id: p.id,
      householdId: p.householdId,
      householdLabel:
        labelByHhId.get(p.householdId) ?? `Household #${p.householdId}`,
      source: (p.source as IncomingPaymentSource | null) ?? null,
      payerNameNormalized: p.payerNameNormalized ?? null,
      payerEmailNormalized: p.payerEmailNormalized ?? null,
      displayLabel: p.displayLabel,
      createdAt: p.createdAt.toISOString(),
    }));

    const matcherPayers = payerRows.map((p) => ({
      householdId: p.householdId,
      source: (p.source as IncomingPaymentSource | null) ?? null,
      payerNameNormalized: p.payerNameNormalized,
      payerEmailNormalized: p.payerEmailNormalized,
    }));

    const duplicateCandidates = recentPaymentRows.map((p) => ({
      id: p.id,
      householdId: p.householdId,
      householdLabel:
        labelByHhId.get(p.householdId) ?? `Household #${p.householdId}`,
      payerName: p.payerName ?? null,
      amount: Number(p.amount),
      source: p.source as PaymentSource,
      datetime: p.datetime,
    }));

    const pendingIncomingPayments: IncomingPaymentDto[] = pendingRows.map(
      (row) => {
        const parsedSource =
          (row.parsedSource as IncomingPaymentSource | null) ?? null;
        const amount =
          row.amount !== null && row.amount !== undefined
            ? Number(row.amount)
            : null;
        const liveMatch = matchIncomingPaymentToHousehold(
          {
            parsedSource,
            payerName: row.payerName,
            payerEmail: row.payerEmail,
            memo: row.memo,
          },
          matcherPayers,
          householdRows,
          studentRows
        );
        const suggestedHouseholdId =
          liveMatch.suggestedHouseholdId ?? row.suggestedHouseholdId ?? null;
        const matchReason = liveMatch.matchReason ?? row.matchReason ?? null;

        const possibleDuplicate = findPossibleDuplicatePayment(
          {
            amount,
            parsedSource,
            paymentDatetime: row.paymentDatetime ?? row.emailReceivedAt,
            suggestedHouseholdId,
          },
          duplicateCandidates
        );

        return {
          id: row.id,
          status: row.status as IncomingPaymentStatus,
          emailMessageId: row.emailMessageId,
          transactionRef: row.transactionRef ?? null,
          parsedSource,
          parseStatus: row.parseStatus as IncomingPaymentParseStatus,
          amount,
          paymentDatetime: row.paymentDatetime
            ? row.paymentDatetime.toISOString()
            : null,
          payerName: row.payerName ?? null,
          payerEmail: row.payerEmail ?? null,
          memo: row.memo ?? null,
          suggestedHouseholdId,
          matchedStudentIds: liveMatch.matchedStudentIds,
          matchReason,
          rawSubject: row.rawSubject ?? null,
          rawFrom: row.rawFrom ?? null,
          rawTo: row.rawTo ?? null,
          rawText: row.rawText ?? null,
          emailReceivedAt: row.emailReceivedAt.toISOString(),
          reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
          createdAt: row.createdAt.toISOString(),
          possibleDuplicate,
        };
      }
    );

    return {
      pendingIncomingPayments,
      householdPayers: payerDtos,
      resendConfig,
    };
  } catch {
    return {
      pendingIncomingPayments: [],
      householdPayers: [],
      resendConfig,
    };
  }
}

function startsWithUppercase(value: string): boolean {
  const first = value.charAt(0);
  return first !== first.toLowerCase() && first === first.toUpperCase();
}

function pickCanonicalSpelling(variants: Map<string, number>): string {
  const ranked = [...variants.entries()].sort(([a, countA], [b, countB]) => {
    if (countB !== countA) return countB - countA;
    const upperA = startsWithUppercase(a);
    const upperB = startsWithUppercase(b);
    if (upperA !== upperB) return upperA ? -1 : 1;
    return a.localeCompare(b);
  });
  return ranked[0][0];
}

export function pickCanonicalCities(
  rawCities: (string | null | undefined)[]
): string[] {
  const groups = new Map<string, Map<string, number>>();
  for (const raw of rawCities) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    let variants = groups.get(lower);
    if (!variants) {
      variants = new Map<string, number>();
      groups.set(lower, variants);
    }
    variants.set(trimmed, (variants.get(trimmed) ?? 0) + 1);
  }

  return [...groups.values()]
    .map(pickCanonicalSpelling)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

export async function resolveCanonicalCityFromDb(
  city: string | null | undefined,
  excludeStudentId?: number
): Promise<string | null> {
  const trimmed = city?.trim();
  if (!trimmed) return null;

  const db = getDb();
  const normalizedTarget = trimmed.toLowerCase();
  const whereClause =
    excludeStudentId !== undefined
      ? and(
          isNotNull(students.city),
          sql`lower(btrim(${students.city})) = ${normalizedTarget}`,
          ne(students.id, excludeStudentId)
        )
      : and(
          isNotNull(students.city),
          sql`lower(btrim(${students.city})) = ${normalizedTarget}`
        );

  const rows = await db
    .select({ city: students.city })
    .from(students)
    .where(whereClause);

  if (rows.length === 0) return trimmed;

  const variants = new Map<string, number>();
  for (const row of rows) {
    const existing = row.city?.trim();
    if (!existing) continue;
    variants.set(existing, (variants.get(existing) ?? 0) + 1);
  }
  if (variants.size === 0) return trimmed;

  return pickCanonicalSpelling(variants);
}
