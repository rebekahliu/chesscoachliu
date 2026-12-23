import { asc, desc, eq, inArray, sql } from "drizzle-orm";
import { classifyDatabaseError, getDb, isDatabaseConfigured } from "@/db";
import {
  classes,
  classSchedules,
  payments,
  ratings,
  sessions,
  sessionStudents,
  standings,
  studentClasses,
  students,
  type RatingRow,
} from "@/db/schema";
import { weekdayOrder } from "./format";
import type {
  ClassDto,
  ClassLocation,
  ClassScheduleDto,
  DashboardStatsDto,
  DatabaseStatus,
  HealthPayload,
  PaymentDto,
  PaymentSource,
  PaymentSummaryDto,
  RatingDto,
  RatingSnapshotDto,
  RatingSource,
  RefItem,
  SessionDto,
  StandingDto,
  StudentDetailDto,
  StudentGender,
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
      ratings_ready: boolean;
      standings_ready: boolean;
      payments_ready: boolean;
      sessions_ready: boolean;
      student_classes_ready: boolean;
      session_students_ready: boolean;
    }>(
      sql`SELECT
        version() AS version,
        to_regclass('public.students') IS NOT NULL AS students_ready,
        to_regclass('public.classes') IS NOT NULL AS classes_ready,
        to_regclass('public.class_schedules') IS NOT NULL AS class_schedules_ready,
        to_regclass('public.ratings') IS NOT NULL AS ratings_ready,
        to_regclass('public.standings') IS NOT NULL AS standings_ready,
        to_regclass('public.payments') IS NOT NULL AS payments_ready,
        to_regclass('public.sessions') IS NOT NULL AS sessions_ready,
        to_regclass('public.student_classes') IS NOT NULL AS student_classes_ready,
        to_regclass('public.session_students') IS NOT NULL AS session_students_ready`
    );

    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    const row = result.rows[0];
    const postgresVersion = formatPostgresVersion(row?.version);
    const schemaReady = Boolean(
      row?.students_ready &&
        row?.classes_ready &&
        row?.class_schedules_ready &&
        row?.ratings_ready &&
        row?.standings_ready &&
        row?.payments_ready &&
        row?.sessions_ready &&
        row?.student_classes_ready &&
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
      ratingRows,
      standingRows,
      sessionRows,
      sessionStudentRows,
    ] = await Promise.all([
      db.select().from(students).orderBy(students.name, students.id),
      db.select().from(classes).orderBy(classes.name, classes.id),
      db.select().from(classSchedules),
      db.select().from(studentClasses),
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
    const classEnrollmentCount = new Map<number, number>();
    const classSessionCount = new Map<number, number>();
    for (const c of classRows) {
      classById.set(c.id, c);
      classEnrollmentCount.set(c.id, 0);
      classSessionCount.set(c.id, 0);
    }

    const classIdsByStudent = new Map<number, number[]>();
    for (const e of enrollmentRows) {
      const list = classIdsByStudent.get(e.studentId) ?? [];
      list.push(e.classId);
      classIdsByStudent.set(e.studentId, list);
      classEnrollmentCount.set(e.classId, (classEnrollmentCount.get(e.classId) ?? 0) + 1);
    }

    const sessionById = new Map<number, (typeof sessionRows)[number]>();
    for (const s of sessionRows) {
      sessionById.set(s.id, s);
      if (s.classId !== null) {
        classSessionCount.set(s.classId, (classSessionCount.get(s.classId) ?? 0) + 1);
      }
    }

    const todayIso = new Date().toISOString().slice(0, 10);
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
      const cIds = classIdsByStudent.get(s.id) ?? [];
      const enrolledRefs: RefItem[] = cIds
        .map((cid) => classById.get(cid))
        .filter((c): c is NonNullable<typeof c> => Boolean(c))
        .map((c) => ({ id: c.id, name: c.name }));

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
      if (gender === "female") femaleCount++;
      else if (gender === "male") maleCount++;

      const primaryUscfRating =
        latestCurrent?.rating ?? latestOfficial?.rating ?? null;
      if (primaryUscfRating !== null) {
        uscfRatingSum += primaryUscfRating;
        uscfRatedCount++;
      }

      const primaryUscfDelta = currentDelta ?? officialDelta;
      if (primaryUscfDelta !== null) {
        if (primaryUscfDelta > 0) uscfGainers++;
        else if (primaryUscfDelta < 0) uscfDecliners++;
      }

      return {
        id: s.id,
        name: s.name,
        gender,
        uscfId: s.uscfId,
        chessComId: s.chessComId,
        startDate: s.startDate,
        birthday: s.birthday,
        classIds: enrolledRefs.map((r) => r.id),
        classes: enrolledRefs,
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
        totalStudents: studentDtos.length,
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
      allSessionRows,
      allSessionStudents,
      studentRatings,
      studentStandings,
      studentPayments,
      allStudents,
    ] = await Promise.all([
      db.select().from(classes).orderBy(classes.name, classes.id),
      db.select().from(classSchedules),
      db.select().from(studentClasses),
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
      db
        .select()
        .from(payments)
        .where(eq(payments.studentId, id))
        .orderBy(desc(payments.datetime), desc(payments.id)),
      db.select({ id: students.id, name: students.name }).from(students),
    ]);

    const schedulesByClass = groupSchedulesByClass(scheduleRows);

    const classEnrollCount = new Map<number, number>();
    const studentClassIds = new Set<number>();
    for (const e of allEnrollments) {
      classEnrollCount.set(e.classId, (classEnrollCount.get(e.classId) ?? 0) + 1);
      if (e.studentId === id) {
        studentClassIds.add(e.classId);
      }
    }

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

        return {
          id: s.id,
          classId: s.classId,
          className: cls?.name ?? null,
          classType: cls?.type ?? null,
          classLocation: cls?.location ?? null,
          classDuration: cls?.duration ?? null,
          studentIds: attendees.map((a) => a.id),
          students: attendees,
          datetime: s.datetime.toISOString(),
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

    let totalPaid = 0;
    const paymentDtos: PaymentDto[] = studentPayments.map((p) => {
      const amount = Number(p.amount);
      if (Number.isFinite(amount)) {
        totalPaid += amount;
      }
      return {
        id: p.id,
        studentId: p.studentId,
        studentName: student.name,
        datetime: p.datetime.toISOString(),
        amount,
        source: p.source as PaymentSource,
      };
    });

    const enrolledClasses = allClassDtos.filter((c) => studentClassIds.has(c.id));

    return {
      dbStatus: { status: "connected", schemaReady: true },
      student: {
        id: student.id,
        name: student.name,
        gender: (student.gender as StudentGender | null) ?? null,
        uscfId: student.uscfId,
        chessComId: student.chessComId,
        startDate: student.startDate,
        birthday: student.birthday,
        classIds: enrolledClasses.map((c) => c.id),
        classes: enrolledClasses,
        allClasses: allClassDtos,
        ratings: ratingDtos,
        standings: standingDtos,
        sessions: sessionDtos,
        payments: paymentDtos,
        totalPaid: Math.round(totalPaid * 100) / 100,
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
    const [classRows, scheduleRows, enrollmentRows, sessionRows] = await Promise.all([
      db.select().from(classes).orderBy(classes.name, classes.id),
      db.select().from(classSchedules),
      db.select().from(studentClasses),
      db.select({ id: sessions.id, classId: sessions.classId }).from(sessions),
    ]);

    const schedulesByClass = groupSchedulesByClass(scheduleRows);

    const enrollCount = new Map<number, number>();
    for (const e of enrollmentRows) {
      enrollCount.set(e.classId, (enrollCount.get(e.classId) ?? 0) + 1);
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
  students: { id: number; name: string; classIds: number[] }[];
}> {
  if (!isDatabaseConfigured()) {
    return {
      dbStatus: unconfiguredStatus(),
      sessions: [],
      classes: [],
      students: [],
    };
  }

  try {
    const db = getDb();
    const [
      sessionRows,
      sessionStudentRows,
      classRows,
      scheduleRows,
      studentRows,
      enrollmentRows,
    ] = await Promise.all([
      db.select().from(sessions).orderBy(desc(sessions.datetime), desc(sessions.id)),
      db.select().from(sessionStudents),
      db.select().from(classes).orderBy(classes.name, classes.id),
      db.select().from(classSchedules),
      db
        .select({ id: students.id, name: students.name })
        .from(students)
        .orderBy(students.name, students.id),
      db.select().from(studentClasses),
    ]);

    const schedulesByClass = groupSchedulesByClass(scheduleRows);

    const enrollCount = new Map<number, number>();
    const classIdsByStudent = new Map<number, number[]>();
    for (const e of enrollmentRows) {
      enrollCount.set(e.classId, (enrollCount.get(e.classId) ?? 0) + 1);
      const list = classIdsByStudent.get(e.studentId) ?? [];
      list.push(e.classId);
      classIdsByStudent.set(e.studentId, list);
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

      return {
        id: s.id,
        classId: s.classId,
        className: cls?.name ?? null,
        classType: cls?.type ?? null,
        classLocation: cls?.location ?? null,
        classDuration: cls?.duration ?? null,
        studentIds: attendees.map((a) => a.id),
        students: attendees,
        datetime: s.datetime.toISOString(),
      };
    });

    return {
      dbStatus: { status: "connected", schemaReady: true },
      sessions: sessionDtos,
      classes: classDtos,
      students: studentRows.map((st) => ({
        id: st.id,
        name: st.name,
        classIds: classIdsByStudent.get(st.id) ?? [],
      })),
    };
  } catch (err) {
    return {
      dbStatus: toDbStatusFromError(err),
      sessions: [],
      classes: [],
      students: [],
    };
  }
}

export async function getPaymentsList(): Promise<{
  dbStatus: DatabaseStatus;
  payments: PaymentDto[];
  students: RefItem[];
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
      students: [],
      summary: emptySummary,
    };
  }

  try {
    const db = getDb();
    const [paymentRows, studentRows] = await Promise.all([
      db.select().from(payments).orderBy(desc(payments.datetime), desc(payments.id)),
      db
        .select({ id: students.id, name: students.name })
        .from(students)
        .orderBy(students.name, students.id),
    ]);

    const nameById = new Map<number, string>();
    for (const st of studentRows) {
      nameById.set(st.id, st.name);
    }

    const paymentDtos: PaymentDto[] = paymentRows.map((p) => ({
      id: p.id,
      studentId: p.studentId,
      studentName: nameById.get(p.studentId) ?? `Student #${p.studentId}`,
      datetime: p.datetime.toISOString(),
      amount: Number(p.amount),
      source: p.source as PaymentSource,
    }));

    return {
      dbStatus: { status: "connected", schemaReady: true },
      payments: paymentDtos,
      students: studentRows,
      summary: buildPaymentSummary(paymentDtos),
    };
  } catch (err) {
    return {
      dbStatus: toDbStatusFromError(err),
      payments: [],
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
