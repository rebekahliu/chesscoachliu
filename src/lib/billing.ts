import type {
  BalanceStatus,
  ClassLocation,
  HouseholdMonthSessionDto,
  HouseholdMonthlyBalanceDto,
  MonthlyBookkeepingKpisDto,
  MonthlyEarningsDto,
  PaymentDto,
  PaymentsBookkeepingPayloadDto,
  PaymentSource,
  StudentOptionItem,
  UnassignedStudentBalanceDto,
  YearlyEarningsDto,
} from "./types";

export const COACH_TIMEZONE =
  process.env.NEXT_PUBLIC_COACH_TIMEZONE?.trim() || "America/Los_Angeles";

export function formatHouseholdLabel(
  parentNames: string[],
  studentNames: string[] = []
): string {
  const cleanedParents = parentNames.map((n) => n.trim()).filter(Boolean);
  if (cleanedParents.length > 0) {
    return cleanedParents.join(" & ");
  }
  const cleanedStudents = studentNames.map((n) => n.trim()).filter(Boolean);
  if (cleanedStudents.length > 0) {
    return `${cleanedStudents.join(" & ")} Household`;
  }
  return "Unnamed Household";
}

export function toCents(amount: number): number {
  return Math.round(amount * 100);
}

export function fromCents(cents: number): number {
  return cents === 0 ? 0 : cents / 100;
}

export function roundMoney(amount: number): number {
  return fromCents(toCents(amount));
}

export function getEffectiveSessionDuration(
  sessionDurationOverride: number | null | undefined,
  classDuration: number | null | undefined
): number | null {
  if (
    sessionDurationOverride !== null &&
    sessionDurationOverride !== undefined &&
    Number.isFinite(sessionDurationOverride) &&
    sessionDurationOverride > 0
  ) {
    return Math.round(sessionDurationOverride);
  }
  if (
    classDuration !== null &&
    classDuration !== undefined &&
    Number.isFinite(classDuration) &&
    classDuration > 0
  ) {
    return Math.round(classDuration);
  }
  return null;
}

export function getTieredSessionRate(
  attendeeCount: number,
  durationMinutes?: number | null
): number {
  if (attendeeCount <= 0) return 0;

  const hasValidDuration =
    durationMinutes !== null &&
    durationMinutes !== undefined &&
    Number.isFinite(durationMinutes) &&
    durationMinutes > 0;
  const roundedDuration = hasValidDuration ? Math.round(durationMinutes) : null;

  if (roundedDuration === 30) {
    if (attendeeCount === 1) return 45;
    if (attendeeCount === 2) return 35;
    if (attendeeCount <= 4) return 30;
    return 25;
  }

  let hourlyRate = 0;
  if (attendeeCount === 1) hourlyRate = 80;
  else if (attendeeCount === 2) hourlyRate = 45;
  else if (attendeeCount === 3) hourlyRate = 40;
  else if (attendeeCount <= 5) hourlyRate = 35;
  else hourlyRate = 30;

  if (hasValidDuration && roundedDuration !== 60) {
    return roundMoney((hourlyRate * durationMinutes) / 60);
  }

  return hourlyRate;
}

export function getEffectiveSessionRate(
  attendeeCount: number,
  priceOverride: number | null | undefined,
  durationMinutes?: number | null
): number {
  if (
    priceOverride !== null &&
    priceOverride !== undefined &&
    Number.isFinite(priceOverride)
  ) {
    return roundMoney(priceOverride);
  }
  return getTieredSessionRate(attendeeCount, durationMinutes);
}

export function getBalanceStatus(balance: number): BalanceStatus {
  const cents = toCents(balance);
  if (cents < 0) return "owes";
  if (cents > 0) return "overpaid";
  return "settled";
}

export function toYearMonthKey(
  dateInput: Date | string,
  timeZone: string = COACH_TIMEZONE
): string {
  const date = typeof dateInput === "string" ? new Date(dateInput) : dateInput;
  if (Number.isNaN(date.getTime())) {
    return getCurrentYearMonthKey(new Date(), timeZone);
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(date);
  const year = parts.find((p) => p.type === "year")?.value ?? "";
  const month = parts.find((p) => p.type === "month")?.value ?? "";
  return `${year}-${month}`;
}

export function getCurrentYearMonthKey(
  now: Date = new Date(),
  timeZone: string = COACH_TIMEZONE
): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value ?? "1970";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  return `${year}-${month}`;
}

export function isValidYearMonthKey(
  value: string | null | undefined
): value is string {
  if (typeof value !== "string") return false;
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

export function shiftYearMonthKey(monthKey: string, deltaMonths: number): string {
  if (!isValidYearMonthKey(monthKey)) {
    return getCurrentYearMonthKey();
  }
  const [yStr, mStr] = monthKey.split("-");
  const shifted = new Date(Date.UTC(Number(yStr), Number(mStr) - 1 + deltaMonths, 1));
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

export function formatYearMonthLabel(monthKey: string): string {
  if (!isValidYearMonthKey(monthKey)) return monthKey;
  const [yStr, mStr] = monthKey.split("-");
  const ref = new Date(Date.UTC(Number(yStr), Number(mStr) - 1, 15));
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(ref);
}

export function formatShortYearMonthLabel(monthKey: string): string {
  if (!isValidYearMonthKey(monthKey)) return monthKey;
  const [yStr, mStr] = monthKey.split("-");
  const ref = new Date(Date.UTC(Number(yStr), Number(mStr) - 1, 15));
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(ref);
}

export interface ComputeBookkeepingInput {
  selectedMonth: string;
  currentMonth?: string;
  households: { id: number; parentNames: string[] }[];
  students: {
    id: number;
    name: string;
    isActive?: boolean;
    householdId: number | null;
  }[];
  classes: { id: number; name: string; location: ClassLocation; duration: number }[];
  sessions: {
    id: number;
    classId: number | null;
    className?: string | null;
    title?: string | null;
    datetime: Date | string;
    duration: number | null;
    pricePerStudent: number | null;
  }[];
  sessionAttendances: { sessionId: number; studentId: number }[];
  payments: {
    id: number;
    householdId: number;
    payerName: string | null;
    datetime: Date | string;
    amount: number;
    source: PaymentSource;
    note: string | null;
  }[];
  timeZone?: string;
}

interface EarningsAccumulator {
  sessionCount: number;
  attendanceCount: number;
  earnedCents: number;
  collectedCents: number;
  bySourceCents: Record<PaymentSource, number>;
}

function createEarningsAccumulator(): EarningsAccumulator {
  return {
    sessionCount: 0,
    attendanceCount: 0,
    earnedCents: 0,
    collectedCents: 0,
    bySourceCents: { paypal: 0, zelle: 0, cash: 0 },
  };
}

function toIsoString(input: Date | string): string {
  if (input instanceof Date) return input.toISOString();
  const parsed = new Date(input);
  return Number.isNaN(parsed.getTime()) ? input : parsed.toISOString();
}

export function computeMonthlyBookkeeping(
  input: ComputeBookkeepingInput
): PaymentsBookkeepingPayloadDto {
  const timeZone = input.timeZone ?? COACH_TIMEZONE;
  const currentMonth =
    input.currentMonth && isValidYearMonthKey(input.currentMonth)
      ? input.currentMonth
      : getCurrentYearMonthKey(new Date(), timeZone);
  const selectedMonth = isValidYearMonthKey(input.selectedMonth)
    ? input.selectedMonth
    : currentMonth;

  const validHouseholdIds = new Set(input.households.map((hh) => hh.id));
  const studentsByHousehold = new Map<number, StudentOptionItem[]>();
  for (const hh of input.households) {
    studentsByHousehold.set(hh.id, []);
  }

  const studentById = new Map<
    number,
    { id: number; name: string; isActive: boolean; householdId: number | null }
  >();
  for (const st of input.students) {
    const validHouseholdId =
      st.householdId !== null && validHouseholdIds.has(st.householdId)
        ? st.householdId
        : null;
    const info = {
      id: st.id,
      name: st.name,
      isActive: st.isActive ?? true,
      householdId: validHouseholdId,
    };
    studentById.set(st.id, info);
    if (validHouseholdId !== null) {
      const list = studentsByHousehold.get(validHouseholdId) ?? [];
      list.push({ id: info.id, name: info.name, isActive: info.isActive });
      studentsByHousehold.set(validHouseholdId, list);
    }
  }
  for (const list of studentsByHousehold.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name));
  }

  const householdLabelById = new Map<number, string>();
  for (const hh of input.households) {
    const hhStudentNames = (studentsByHousehold.get(hh.id) ?? []).map(
      (s) => s.name
    );
    householdLabelById.set(
      hh.id,
      formatHouseholdLabel(hh.parentNames, hhStudentNames)
    );
  }

  const classById = new Map<
    number,
    { id: number; name: string; location: ClassLocation; duration: number }
  >();
  for (const cls of input.classes) {
    classById.set(cls.id, cls);
  }

  // Group attendee student IDs by session
  const attendeeIdsBySession = new Map<number, number[]>();
  for (const att of input.sessionAttendances) {
    const list = attendeeIdsBySession.get(att.sessionId) ?? [];
    list.push(att.studentId);
    attendeeIdsBySession.set(att.sessionId, list);
  }

  const monthlyMap = new Map<string, EarningsAccumulator>();
  const yearlyMap = new Map<string, EarningsAccumulator>();

  const getMonthAcc = (key: string): EarningsAccumulator => {
    let acc = monthlyMap.get(key);
    if (!acc) {
      acc = createEarningsAccumulator();
      monthlyMap.set(key, acc);
    }
    return acc;
  };

  const getYearAcc = (key: string): EarningsAccumulator => {
    let acc = yearlyMap.get(key);
    if (!acc) {
      acc = createEarningsAccumulator();
      yearlyMap.set(key, acc);
    }
    return acc;
  };

  // Per-household tracking
  const priorChargedCents = new Map<number, number>();
  const priorPaidCents = new Map<number, number>();
  const monthChargedCents = new Map<number, number>();
  const monthPaidCents = new Map<number, number>();
  const monthSessionsByHousehold = new Map<number, HouseholdMonthSessionDto[]>();
  const monthPaymentsByHousehold = new Map<number, PaymentDto[]>();

  // Unassigned student tracking (students with householdId === null)
  const unassignedPriorChargedCents = new Map<number, number>();
  const unassignedMonthChargedCents = new Map<number, number>();
  const unassignedMonthSessionCount = new Map<number, number>();

  // Process all sessions
  for (const s of input.sessions) {
    const cls = s.classId !== null ? classById.get(s.classId) : undefined;
    const attendeeIds = attendeeIdsBySession.get(s.id) ?? [];
    const attendeeCount = attendeeIds.length;
    const isCustomDuration =
      s.duration !== null &&
      s.duration !== undefined &&
      Number.isFinite(s.duration) &&
      s.duration > 0;
    const effectiveDuration = getEffectiveSessionDuration(
      isCustomDuration ? s.duration : null,
      cls?.duration
    );
    const isCustomRate =
      s.pricePerStudent !== null &&
      s.pricePerStudent !== undefined &&
      Number.isFinite(s.pricePerStudent);
    const effectiveRate = getEffectiveSessionRate(
      attendeeCount,
      isCustomRate ? s.pricePerStudent : null,
      effectiveDuration
    );
    const rateCents = toCents(effectiveRate);
    const sessionEarnedCents = rateCents * attendeeCount;
    const monthKey = toYearMonthKey(s.datetime, timeZone);
    const yearKey = monthKey.slice(0, 4);

    const mAcc = getMonthAcc(monthKey);
    mAcc.sessionCount += 1;
    mAcc.attendanceCount += attendeeCount;
    mAcc.earnedCents += sessionEarnedCents;

    const yAcc = getYearAcc(yearKey);
    yAcc.sessionCount += 1;
    yAcc.attendanceCount += attendeeCount;
    yAcc.earnedCents += sessionEarnedCents;

    if (monthKey < selectedMonth) {
      for (const sid of attendeeIds) {
        const st = studentById.get(sid);
        if (!st) continue;
        if (st.householdId !== null) {
          priorChargedCents.set(
            st.householdId,
            (priorChargedCents.get(st.householdId) ?? 0) + rateCents
          );
        } else {
          unassignedPriorChargedCents.set(
            sid,
            (unassignedPriorChargedCents.get(sid) ?? 0) + rateCents
          );
        }
      }
    } else if (monthKey === selectedMonth) {
      const isoDt = toIsoString(s.datetime);
      for (const sid of attendeeIds) {
        const st = studentById.get(sid);
        if (!st) continue;
        if (st.householdId !== null) {
          monthChargedCents.set(
            st.householdId,
            (monthChargedCents.get(st.householdId) ?? 0) + rateCents
          );
          const list = monthSessionsByHousehold.get(st.householdId) ?? [];
          list.push({
            sessionId: s.id,
            studentId: st.id,
            studentName: st.name,
            datetime: isoDt,
            classId: s.classId,
            className: s.className ?? cls?.name ?? s.title ?? null,
            classLocation: cls?.location ?? null,
            classDuration: cls?.duration ?? null,
            effectiveDuration,
            isCustomDuration,
            attendeeCount,
            rate: effectiveRate,
            isCustomRate,
          });
          monthSessionsByHousehold.set(st.householdId, list);
        } else {
          unassignedMonthChargedCents.set(
            sid,
            (unassignedMonthChargedCents.get(sid) ?? 0) + rateCents
          );
          unassignedMonthSessionCount.set(
            sid,
            (unassignedMonthSessionCount.get(sid) ?? 0) + 1
          );
        }
      }
    }
  }

  // Process all payments
  const selectedMonthPayments: PaymentDto[] = [];
  for (const p of input.payments) {
    const amountCents = toCents(p.amount);
    const monthKey = toYearMonthKey(p.datetime, timeZone);
    const yearKey = monthKey.slice(0, 4);

    const mAcc = getMonthAcc(monthKey);
    mAcc.collectedCents += amountCents;
    if (p.source in mAcc.bySourceCents) {
      mAcc.bySourceCents[p.source] += amountCents;
    }

    const yAcc = getYearAcc(yearKey);
    yAcc.collectedCents += amountCents;
    if (p.source in yAcc.bySourceCents) {
      yAcc.bySourceCents[p.source] += amountCents;
    }

    if (monthKey < selectedMonth) {
      priorPaidCents.set(
        p.householdId,
        (priorPaidCents.get(p.householdId) ?? 0) + amountCents
      );
    } else if (monthKey === selectedMonth) {
      const dto: PaymentDto = {
        id: p.id,
        householdId: p.householdId,
        householdLabel:
          householdLabelById.get(p.householdId) ?? `Household #${p.householdId}`,
        payerName: p.payerName ?? null,
        datetime: toIsoString(p.datetime),
        amount: fromCents(amountCents),
        source: p.source,
        note: p.note ?? null,
      };
      selectedMonthPayments.push(dto);
      monthPaidCents.set(
        p.householdId,
        (monthPaidCents.get(p.householdId) ?? 0) + amountCents
      );
      const list = monthPaymentsByHousehold.get(p.householdId) ?? [];
      list.push(dto);
      monthPaymentsByHousehold.set(p.householdId, list);
    }
  }

  // Sort selected month payments newest first
  selectedMonthPayments.sort((a, b) => {
    const tCmp = Date.parse(b.datetime) - Date.parse(a.datetime);
    return tCmp !== 0 ? tCmp : b.id - a.id;
  });

  // Build per-household rows & KPI aggregates
  let totalOwedCents = 0;
  let totalOverpaidCents = 0;
  let owesCount = 0;
  let overpaidCount = 0;
  let settledActiveCount = 0;
  let activeHouseholdCount = 0;

  const householdRows: HouseholdMonthlyBalanceDto[] = input.households.map((hh) => {
    const hhStudents = studentsByHousehold.get(hh.id) ?? [];
    const hasActiveStudent = hhStudents.some((st) => st.isActive);
    const pCharged = priorChargedCents.get(hh.id) ?? 0;
    const pPaid = priorPaidCents.get(hh.id) ?? 0;
    const mCharged = monthChargedCents.get(hh.id) ?? 0;
    const mPaid = monthPaidCents.get(hh.id) ?? 0;
    const priorBalCents = pPaid - pCharged;
    const endingBalCents = priorBalCents - mCharged + mPaid;

    const sessions = (monthSessionsByHousehold.get(hh.id) ?? []).sort((a, b) => {
      const tCmp = Date.parse(b.datetime) - Date.parse(a.datetime);
      if (tCmp !== 0) return tCmp;
      if (b.sessionId !== a.sessionId) return b.sessionId - a.sessionId;
      return a.studentName.localeCompare(b.studentName);
    });
    const payments = (monthPaymentsByHousehold.get(hh.id) ?? []).sort((a, b) => {
      const tCmp = Date.parse(b.datetime) - Date.parse(a.datetime);
      return tCmp !== 0 ? tCmp : b.id - a.id;
    });

    const status: BalanceStatus =
      endingBalCents < 0 ? "owes" : endingBalCents > 0 ? "overpaid" : "settled";

    const hasActivityOrBalance =
      sessions.length > 0 ||
      payments.length > 0 ||
      priorBalCents !== 0 ||
      endingBalCents !== 0;

    if (hasActivityOrBalance) {
      activeHouseholdCount += 1;
      if (status === "settled") {
        settledActiveCount += 1;
      }
    }
    if (endingBalCents < 0) {
      owesCount += 1;
      totalOwedCents += Math.abs(endingBalCents);
    } else if (endingBalCents > 0) {
      overpaidCount += 1;
      totalOverpaidCents += endingBalCents;
    }

    return {
      householdId: hh.id,
      householdLabel:
        householdLabelById.get(hh.id) ??
        formatHouseholdLabel(
          hh.parentNames,
          hhStudents.map((s) => s.name)
        ),
      parentNames: hh.parentNames,
      students: hhStudents,
      hasActiveStudent,
      priorBalance: fromCents(priorBalCents),
      monthSessionCount: sessions.length,
      monthCharged: fromCents(mCharged),
      monthPaid: fromCents(mPaid),
      endingBalance: fromCents(endingBalCents),
      status,
      hasActivityOrBalance,
      sessions,
      payments,
    };
  });

  // Default order: largest owed first, then largest overpaid, then settled, then A-Z
  householdRows.sort((a, b) => {
    const rank = (s: BalanceStatus) => (s === "owes" ? 0 : s === "overpaid" ? 1 : 2);
    const rDiff = rank(a.status) - rank(b.status);
    if (rDiff !== 0) return rDiff;
    if (a.status === "owes") {
      const amtDiff = a.endingBalance - b.endingBalance;
      if (amtDiff !== 0) return amtDiff;
    } else if (a.status === "overpaid") {
      const amtDiff = b.endingBalance - a.endingBalance;
      if (amtDiff !== 0) return amtDiff;
    }
    return a.householdLabel.localeCompare(b.householdLabel);
  });

  // Build unassigned students rows (for students without a household yet)
  let unassignedOwedCount = 0;
  let unassignedOwedCents = 0;
  const unassignedStudentRows: UnassignedStudentBalanceDto[] = [];

  for (const st of studentById.values()) {
    if (st.householdId !== null) continue;
    const pCharged = unassignedPriorChargedCents.get(st.id) ?? 0;
    const mCharged = unassignedMonthChargedCents.get(st.id) ?? 0;
    const mSessions = unassignedMonthSessionCount.get(st.id) ?? 0;
    const totalUnpaidCents = pCharged + mCharged;
    if (totalUnpaidCents > 0) {
      unassignedOwedCount += 1;
      unassignedOwedCents += totalUnpaidCents;
      totalOwedCents += totalUnpaidCents;
    }
    if (st.isActive || totalUnpaidCents > 0) {
      unassignedStudentRows.push({
        studentId: st.id,
        studentName: st.name,
        isActive: st.isActive,
        priorCharged: fromCents(pCharged),
        monthSessionCount: mSessions,
        monthCharged: fromCents(mCharged),
        totalUnpaid: fromCents(totalUnpaidCents),
      });
    }
  }

  unassignedStudentRows.sort((a, b) => {
    if (b.totalUnpaid !== a.totalUnpaid) return b.totalUnpaid - a.totalUnpaid;
    return a.studentName.localeCompare(b.studentName);
  });

  const selectedAcc = monthlyMap.get(selectedMonth) ?? createEarningsAccumulator();

  const kpis: MonthlyBookkeepingKpisDto = {
    earned: fromCents(selectedAcc.earnedCents),
    collected: fromCents(selectedAcc.collectedCents),
    totalOwed: fromCents(totalOwedCents),
    totalOverpaid: fromCents(totalOverpaidCents),
    owesCount,
    overpaidCount,
    settledActiveCount,
    activeHouseholdCount,
    unassignedOwedCount,
    unassignedOwedTotal: fromCents(unassignedOwedCents),
    sessionCount: selectedAcc.sessionCount,
    attendanceCount: selectedAcc.attendanceCount,
    bySource: {
      paypal: fromCents(selectedAcc.bySourceCents.paypal),
      zelle: fromCents(selectedAcc.bySourceCents.zelle),
      cash: fromCents(selectedAcc.bySourceCents.cash),
    },
  };

  const monthlyEarnings: MonthlyEarningsDto[] = Array.from(monthlyMap.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([month, acc]) => ({
      month,
      sessionCount: acc.sessionCount,
      attendanceCount: acc.attendanceCount,
      earned: fromCents(acc.earnedCents),
      collected: fromCents(acc.collectedCents),
      bySource: {
        paypal: fromCents(acc.bySourceCents.paypal),
        zelle: fromCents(acc.bySourceCents.zelle),
        cash: fromCents(acc.bySourceCents.cash),
      },
    }));

  const yearlyEarnings: YearlyEarningsDto[] = Array.from(yearlyMap.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([year, acc]) => ({
      year,
      sessionCount: acc.sessionCount,
      attendanceCount: acc.attendanceCount,
      earned: fromCents(acc.earnedCents),
      collected: fromCents(acc.collectedCents),
      bySource: {
        paypal: fromCents(acc.bySourceCents.paypal),
        zelle: fromCents(acc.bySourceCents.zelle),
        cash: fromCents(acc.bySourceCents.cash),
      },
    }));

  return {
    selectedMonth,
    currentMonth,
    householdRows,
    unassignedStudentRows,
    kpis,
    monthPayments: selectedMonthPayments,
    monthlyEarnings,
    yearlyEarnings,
  };
}
