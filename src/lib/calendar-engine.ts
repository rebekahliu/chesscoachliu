import { resolveClassRosterOnDate } from "./enrollments";
import { formatTime12h, minutesToHHMM, timeToMinutes } from "./format";
import {
  addDaysToIsoDate,
  formatIsoDateWithWeekday,
  formatWeekRangeLabel,
  getPacificWeekStart,
  getPacificZoneAbbr,
  getWeekDates,
  isoToPacificParts,
} from "./pacific-time";
import type {
  AvailabilityOverrideDto,
  AvailabilityRuleDto,
  CalendarAwayStudentDto,
  CalendarDayDto,
  CalendarEventDto,
  CalendarGhostEventDto,
  CalendarLoggedSessionDto,
  CalendarScheduledStudentDto,
  ClassDto,
  ClassLocation,
  ClassScheduleDto,
  EnrollmentOverrideDto,
  ScheduleOverrideDto,
  TimeIntervalDto,
  WeekCalendarDto,
} from "./types";

export interface NumericInterval {
  startMin: number;
  endMin: number;
}

export function mergeIntervals(intervals: NumericInterval[]): NumericInterval[] {
  const cleaned: NumericInterval[] = [];
  for (const iv of intervals) {
    const startMin = Math.max(0, Math.min(1440, iv.startMin));
    const endMin = Math.max(0, Math.min(1440, iv.endMin));
    if (endMin > startMin) {
      cleaned.push({ startMin, endMin });
    }
  }
  if (cleaned.length === 0) return [];

  cleaned.sort((a, b) =>
    a.startMin !== b.startMin ? a.startMin - b.startMin : a.endMin - b.endMin
  );

  const merged: NumericInterval[] = [{ ...cleaned[0] }];
  for (let i = 1; i < cleaned.length; i++) {
    const curr = cleaned[i];
    const last = merged[merged.length - 1];
    if (curr.startMin <= last.endMin) {
      last.endMin = Math.max(last.endMin, curr.endMin);
    } else {
      merged.push({ ...curr });
    }
  }
  return merged;
}

export function subtractIntervals(
  base: NumericInterval[],
  cuts: NumericInterval[]
): NumericInterval[] {
  const mergedBase = mergeIntervals(base);
  const mergedCuts = mergeIntervals(cuts);
  if (mergedBase.length === 0 || mergedCuts.length === 0) {
    return mergedBase;
  }

  let current = mergedBase;
  for (const cut of mergedCuts) {
    const next: NumericInterval[] = [];
    for (const seg of current) {
      if (cut.endMin <= seg.startMin || cut.startMin >= seg.endMin) {
        next.push(seg);
        continue;
      }
      if (cut.startMin > seg.startMin) {
        next.push({ startMin: seg.startMin, endMin: cut.startMin });
      }
      if (cut.endMin < seg.endMin) {
        next.push({ startMin: cut.endMin, endMin: seg.endMin });
      }
    }
    current = next;
    if (current.length === 0) break;
  }

  return current;
}

function toTimeIntervalDto(iv: NumericInterval): TimeIntervalDto {
  return {
    startMin: iv.startMin,
    endMin: iv.endMin,
    startTime: minutesToHHMM(iv.startMin),
    endTime: minutesToHHMM(iv.endMin),
    durationMin: iv.endMin - iv.startMin,
  };
}

export function computeEffectiveAvailability(
  dayOfWeek: number,
  date: string,
  rules: AvailabilityRuleDto[],
  overrides: AvailabilityOverrideDto[]
): TimeIntervalDto[] {
  const base: NumericInterval[] = rules
    .filter((r) => r.dayOfWeek === dayOfWeek)
    .map((r) => ({
      startMin: timeToMinutes(r.startTime),
      endMin: timeToMinutes(r.endTime),
    }));

  const extraAvailable: NumericInterval[] = overrides
    .filter((o) => o.date === date && o.kind === "available")
    .map((o) => ({
      startMin: timeToMinutes(o.startTime),
      endMin: timeToMinutes(o.endTime),
    }));

  const blocked: NumericInterval[] = overrides
    .filter((o) => o.date === date && o.kind === "unavailable")
    .map((o) => ({
      startMin: timeToMinutes(o.startTime),
      endMin: timeToMinutes(o.endTime),
    }));

  const withExtras = mergeIntervals([...base, ...extraAvailable]);
  const effective = subtractIntervals(withExtras, blocked);
  return effective.map(toTimeIntervalDto);
}

export function isIntervalCoveredBy(
  startMin: number,
  endMin: number,
  availability: TimeIntervalDto[]
): boolean {
  if (endMin <= startMin) return true;
  const remaining = subtractIntervals(
    [{ startMin, endMin }],
    availability.map((a) => ({ startMin: a.startMin, endMin: a.endMin }))
  );
  return remaining.length === 0;
}

function formatCompactMovedLabel(date: string, startTime: string): string {
  return `${formatIsoDateWithWeekday(date)}, ${formatTime12h(startTime)}`;
}

export interface CalendarSessionMatchInput extends CalendarLoggedSessionDto {
  classId: number | null;
  classScheduleId: number | null;
  scheduleOverrideId: number | null;
}

function toLoggedSessionDto(
  session: CalendarSessionMatchInput
): CalendarLoggedSessionDto {
  return {
    id: session.id,
    className: session.className ?? null,
    title: session.title ?? null,
    datetime: session.datetime,
    durationOverride: session.durationOverride,
    effectiveDuration: session.effectiveDuration,
    studentIds: session.studentIds,
    students: session.students,
    pricePerStudentOverride: session.pricePerStudentOverride,
    effectiveRatePerStudent: session.effectiveRatePerStudent,
  };
}

export interface ResolveWeekCalendarInput {
  weekStart: string;
  todayDate: string;
  nowMinutesFromMidnight?: number;
  classes: ClassDto[];
  students: { id: number; name: string; isActive?: boolean }[];
  baseEnrollments?: { studentId: number; classId: number }[];
  enrollmentOverrides?: EnrollmentOverrideDto[];
  scheduleOverrides: ScheduleOverrideDto[];
  availabilityRules: AvailabilityRuleDto[];
  availabilityOverrides: AvailabilityOverrideDto[];
  sessions?: CalendarSessionMatchInput[];
  seriesCounts?: Map<string, number>;
  availabilitySeriesCounts?: Map<string, number>;
}

const MIN_AVAILABLE_SLOT_MINUTES = 15;

export function resolveWeekCalendar(
  input: ResolveWeekCalendarInput
): WeekCalendarDto {
  const normalizedStart = getPacificWeekStart(input.weekStart);
  const weekEnd = addDaysToIsoDate(normalizedStart, 6);
  const weekDates = getWeekDates(normalizedStart);
  const seriesCounts = input.seriesCounts ?? new Map<string, number>();
  const availSeriesCounts =
    input.availabilitySeriesCounts ?? new Map<string, number>();

  const classById = new Map<number, ClassDto>();
  const scheduleById = new Map<
    number,
    { cls: ClassDto; slot: ClassScheduleDto }
  >();
  for (const cls of input.classes) {
    classById.set(cls.id, cls);
    for (const slot of cls.schedules) {
      scheduleById.set(slot.id, { cls, slot });
    }
  }

  const studentNameById = new Map<number, string>();
  const activeStudents: { id: number; name: string }[] = [];
  for (const st of input.students) {
    studentNameById.set(st.id, st.name);
    if (st.isActive !== false) {
      activeStudents.push({ id: st.id, name: st.name });
    }
  }

  const baseClassIdsByStudent = new Map<number, number[]>();
  for (const e of input.baseEnrollments ?? []) {
    const list = baseClassIdsByStudent.get(e.studentId) ?? [];
    list.push(e.classId);
    baseClassIdsByStudent.set(e.studentId, list);
  }

  const overridesByStudent = new Map<number, EnrollmentOverrideDto[]>();
  for (const ov of input.enrollmentOverrides ?? []) {
    const list = overridesByStudent.get(ov.studentId) ?? [];
    list.push(ov);
    overridesByStudent.set(ov.studentId, list);
  }

  const resolveEventRoster = (
    classId: number | null,
    studentId: number | null,
    studentName: string | null,
    date: string
  ): {
    scheduledStudents: CalendarScheduledStudentDto[];
    awayStudents: CalendarAwayStudentDto[];
  } => {
    const base =
      classId !== null
        ? resolveClassRosterOnDate(
            classId,
            date,
            activeStudents,
            baseClassIdsByStudent,
            overridesByStudent
          )
        : { scheduledStudents: [], awayStudents: [] };

    const scheduledStudents = [...base.scheduledStudents];
    if (
      studentId !== null &&
      !scheduledStudents.some((st) => st.id === studentId)
    ) {
      scheduledStudents.push({
        id: studentId,
        name: studentName ?? studentNameById.get(studentId) ?? "Student",
        enrollmentSource: "irregular",
        overrideId: null,
        replacedClassName: null,
      });
      scheduledStudents.sort((a, b) => a.name.localeCompare(b.name));
    }

    return {
      scheduledStudents,
      awayStudents: base.awayStudents,
    };
  };

  const overrideBySlotDate = new Map<string, ScheduleOverrideDto>();
  for (const ov of input.scheduleOverrides) {
    if (
      (ov.kind === "reschedule" || ov.kind === "cancel") &&
      ov.classScheduleId !== null &&
      ov.originalDate !== null
    ) {
      overrideBySlotDate.set(`${ov.classScheduleId}|${ov.originalDate}`, ov);
    }
  }

  const days: CalendarDayDto[] = weekDates.map((wd) => {
    const dayAvailOverrides = input.availabilityOverrides
      .filter((o) => o.date === wd.date)
      .sort((a, b) => a.startTime.localeCompare(b.startTime))
      .map((o) => ({
        ...o,
        seriesCount: o.seriesId ? (availSeriesCounts.get(o.seriesId) ?? 1) : 1,
      }));

    const effectiveAvailability = computeEffectiveAvailability(
      wd.dayOfWeek,
      wd.date,
      input.availabilityRules,
      dayAvailOverrides
    );

    const events: CalendarEventDto[] = [];
    const ghostEvents: CalendarGhostEventDto[] = [];

    // 1. Permanent recurring class slots for this weekday
    for (const cls of input.classes) {
      for (const slot of cls.schedules) {
        if (slot.dayOfWeek !== wd.dayOfWeek) continue;
        const startMin = timeToMinutes(slot.startTime);
        const duration = Math.max(15, cls.duration);
        const endMin = Math.min(1440, startMin + duration);
        const override = overrideBySlotDate.get(`${slot.id}|${wd.date}`);

        if (!override) {
          const roster = resolveEventRoster(cls.id, null, null, wd.date);
          events.push({
            key: `perm-${slot.id}-${wd.date}`,
            source: "permanent",
            date: wd.date,
            dayOfWeek: wd.dayOfWeek,
            startTime: slot.startTime,
            startMin,
            endMin,
            duration,
            title: cls.name,
            classId: cls.id,
            className: cls.name,
            classType: cls.type,
            classScheduleId: slot.id,
            studentId: null,
            studentName: null,
            location: cls.location,
            enrolledCount: roster.scheduledStudents.length,
            capacity: cls.capacity,
            scheduledStudents: roster.scheduledStudents,
            awayStudents: roster.awayStudents,
            overrideId: null,
            seriesId: null,
            seriesCount: 1,
            originalDate: wd.date,
            originalStartTime: slot.startTime,
            movedFromLabel: null,
            note: null,
            outsideAvailability: !isIntervalCoveredBy(
              startMin,
              endMin,
              effectiveAvailability
            ),
            loggedSession: null,
          });
          continue;
        }

        const sCount = override.seriesId
          ? (seriesCounts.get(override.seriesId) ?? 1)
          : 1;

        if (override.kind === "cancel") {
          ghostEvents.push({
            key: `ghost-cancel-${override.id}`,
            kind: "cancelled",
            date: wd.date,
            startTime: slot.startTime,
            startMin,
            endMin,
            duration,
            classId: cls.id,
            className: cls.name,
            classScheduleId: slot.id,
            overrideId: override.id,
            seriesId: override.seriesId,
            seriesCount: sCount,
            movedToLabel: null,
            note: override.note,
          });
        } else if (
          override.kind === "reschedule" &&
          override.targetDate &&
          override.targetStartTime
        ) {
          const isSameSlot =
            override.targetDate === wd.date &&
            override.targetStartTime === slot.startTime;
          if (!isSameSlot) {
            ghostEvents.push({
              key: `ghost-moved-${override.id}`,
              kind: "moved_away",
              date: wd.date,
              startTime: slot.startTime,
              startMin,
              endMin,
              duration,
              classId: cls.id,
              className: cls.name,
              classScheduleId: slot.id,
              overrideId: override.id,
              seriesId: override.seriesId,
              seriesCount: sCount,
              movedToLabel: formatCompactMovedLabel(
                override.targetDate,
                override.targetStartTime
              ),
              note: override.note,
            });
          }
        }
      }
    }

    // 2. Rescheduled & irregular overrides landing on this date
    for (const ov of input.scheduleOverrides) {
      if (ov.targetDate !== wd.date || !ov.targetStartTime) continue;

      const sCount = ov.seriesId ? (seriesCounts.get(ov.seriesId) ?? 1) : 1;

      if (ov.kind === "reschedule") {
        const linkedSlot =
          ov.classScheduleId !== null
            ? scheduleById.get(ov.classScheduleId)
            : undefined;
        const cls =
          linkedSlot?.cls ??
          (ov.classId !== null ? classById.get(ov.classId) : undefined);
        const startMin = timeToMinutes(ov.targetStartTime);
        const duration = Math.max(15, ov.duration ?? cls?.duration ?? 60);
        const endMin = Math.min(1440, startMin + duration);
        const location: ClassLocation = ov.location ?? cls?.location ?? "online";
        const title = ov.title ?? cls?.name ?? "Rescheduled Class";
        const isSameSlot =
          ov.originalDate === wd.date &&
          linkedSlot?.slot.startTime === ov.targetStartTime;
        const movedFromLabel = isSameSlot
          ? null
          : ov.originalDate && linkedSlot?.slot
            ? formatCompactMovedLabel(ov.originalDate, linkedSlot.slot.startTime)
            : ov.originalDate
              ? formatIsoDateWithWeekday(ov.originalDate)
              : null;

        const resolvedStudentName =
          ov.studentId !== null
            ? (studentNameById.get(ov.studentId) ?? null)
            : null;
        const roster = resolveEventRoster(
          cls?.id ?? ov.classId,
          ov.studentId,
          resolvedStudentName,
          wd.date
        );

        events.push({
          key: `resched-${ov.id}`,
          source: "rescheduled",
          date: wd.date,
          dayOfWeek: wd.dayOfWeek,
          startTime: ov.targetStartTime,
          startMin,
          endMin,
          duration,
          title,
          classId: cls?.id ?? ov.classId,
          className: cls?.name ?? null,
          classType: cls?.type ?? null,
          classScheduleId: ov.classScheduleId,
          studentId: ov.studentId,
          studentName: resolvedStudentName,
          location,
          enrolledCount: cls ? roster.scheduledStudents.length : null,
          capacity: cls?.capacity ?? null,
          scheduledStudents: roster.scheduledStudents,
          awayStudents: roster.awayStudents,
          overrideId: ov.id,
          seriesId: ov.seriesId,
          seriesCount: sCount,
          originalDate: ov.originalDate,
          originalStartTime: linkedSlot?.slot.startTime ?? null,
          movedFromLabel,
          note: ov.note,
          outsideAvailability: !isIntervalCoveredBy(
            startMin,
            endMin,
            effectiveAvailability
          ),
          loggedSession: null,
        });
      } else if (ov.kind === "irregular") {
        const cls = ov.classId !== null ? classById.get(ov.classId) : undefined;
        const studentName =
          ov.studentId !== null
            ? (studentNameById.get(ov.studentId) ?? null)
            : null;
        const startMin = timeToMinutes(ov.targetStartTime);
        const duration = Math.max(15, ov.duration ?? cls?.duration ?? 60);
        const endMin = Math.min(1440, startMin + duration);
        const location: ClassLocation = ov.location ?? cls?.location ?? "online";
        const defaultTitle =
          cls && studentName
            ? `${cls.name} · ${studentName}`
            : cls?.name ?? studentName ?? "Session";
        const title = ov.title?.trim() ? ov.title.trim() : defaultTitle;

        const roster = resolveEventRoster(
          cls?.id ?? ov.classId,
          ov.studentId,
          studentName,
          wd.date
        );

        events.push({
          key: `irreg-${ov.id}`,
          source: "irregular",
          date: wd.date,
          dayOfWeek: wd.dayOfWeek,
          startTime: ov.targetStartTime,
          startMin,
          endMin,
          duration,
          title,
          classId: cls?.id ?? ov.classId,
          className: cls?.name ?? null,
          classType: cls?.type ?? "irregular",
          classScheduleId: null,
          studentId: ov.studentId,
          studentName,
          location,
          enrolledCount: cls ? roster.scheduledStudents.length : null,
          capacity: cls?.capacity ?? null,
          scheduledStudents: roster.scheduledStudents,
          awayStudents: roster.awayStudents,
          overrideId: ov.id,
          seriesId: ov.seriesId,
          seriesCount: sCount,
          originalDate: null,
          originalStartTime: null,
          movedFromLabel: null,
          note: ov.note,
          outsideAvailability: !isIntervalCoveredBy(
            startMin,
            endMin,
            effectiveAvailability
          ),
          loggedSession: null,
        });
      }
    }

    events.sort((a, b) =>
      a.startMin !== b.startMin
        ? a.startMin - b.startMin
        : a.title.localeCompare(b.title)
    );
    ghostEvents.sort((a, b) => a.startMin - b.startMin);

    const occupied: NumericInterval[] = events.map((ev) => ({
      startMin: ev.startMin,
      endMin: ev.endMin,
    }));

    const availableSlots = subtractIntervals(
      effectiveAvailability.map((a) => ({
        startMin: a.startMin,
        endMin: a.endMin,
      })),
      occupied
    )
      .filter((iv) => iv.endMin - iv.startMin >= MIN_AVAILABLE_SLOT_MINUTES)
      .map(toTimeIntervalDto);

    return {
      date: wd.date,
      dayOfWeek: wd.dayOfWeek,
      shortDay: wd.shortDay,
      dateLabel: wd.dateLabel,
      isToday: wd.date === input.todayDate,
      effectiveAvailability,
      availableSlots,
      events,
      ghostEvents,
      availabilityOverrides: dayAvailOverrides,
    };
  });

  // 3-tier deterministic session matching (each session matches at most one event)
  const inputSessions = input.sessions ?? [];
  if (inputSessions.length > 0) {
    const indexedSessions = inputSessions.map((session) => ({
      session,
      pacific: isoToPacificParts(session.datetime),
    }));
    const usedSessionIds = new Set<number>();
    const allEvents: CalendarEventDto[] = [];
    for (const day of days) {
      for (const ev of day.events) {
        allEvents.push(ev);
      }
    }

    // Tier 1: Exact scheduleOverrideId link (rescheduled & irregular)
    for (const ev of allEvents) {
      if (ev.loggedSession !== null || ev.overrideId === null) continue;
      const match = indexedSessions.find(
        (item) =>
          !usedSessionIds.has(item.session.id) &&
          item.session.scheduleOverrideId === ev.overrideId
      );
      if (match) {
        ev.loggedSession = toLoggedSessionDto(match.session);
        usedSessionIds.add(match.session.id);
      }
    }

    // Tier 2: classScheduleId + Pacific date (permanent & same-slot duration overrides)
    for (const ev of allEvents) {
      if (ev.loggedSession !== null || ev.classScheduleId === null) continue;
      const candidates = indexedSessions.filter(
        (item) =>
          !usedSessionIds.has(item.session.id) &&
          item.session.classScheduleId === ev.classScheduleId &&
          item.pacific?.date === ev.date
      );
      if (candidates.length === 0) continue;
      const exactTimeMatch = candidates.find(
        (item) => item.pacific?.hhmm === ev.startTime
      );
      const chosen = exactTimeMatch ?? candidates[0];
      ev.loggedSession = toLoggedSessionDto(chosen.session);
      usedSessionIds.add(chosen.session.id);
    }

    // Tier 3a: Legacy/manual exact classId + Pacific date + startTime
    for (const ev of allEvents) {
      if (ev.loggedSession !== null || ev.classId === null) continue;
      const match = indexedSessions.find(
        (item) =>
          !usedSessionIds.has(item.session.id) &&
          item.session.classId === ev.classId &&
          item.pacific?.date === ev.date &&
          item.pacific?.hhmm === ev.startTime
      );
      if (match) {
        ev.loggedSession = toLoggedSessionDto(match.session);
        usedSessionIds.add(match.session.id);
      }
    }

    // Tier 3b: Legacy/manual same-day classId + closest time in Pacific Time
    for (const ev of allEvents) {
      if (ev.loggedSession !== null || ev.classId === null) continue;
      let best: (typeof indexedSessions)[number] | null = null;
      let bestDiff = Number.POSITIVE_INFINITY;
      for (const item of indexedSessions) {
        if (usedSessionIds.has(item.session.id)) continue;
        if (item.session.classId !== ev.classId) continue;
        if (item.pacific?.date !== ev.date) continue;
        const diff = Math.abs(item.pacific.minutesFromMidnight - ev.startMin);
        if (diff < bestDiff) {
          bestDiff = diff;
          best = item;
        }
      }
      if (best) {
        ev.loggedSession = toLoggedSessionDto(best.session);
        usedSessionIds.add(best.session.id);
      }
    }

    // Drive logged calendar events strictly from logged session information
    // and render unmatched logged sessions that fall inside this week.
    const dayByDate = new Map<string, CalendarDayDto>();
    for (const day of days) {
      dayByDate.set(day.date, day);
    }
    const dirtyDates = new Set<string>();
    const pendingMoves: { targetDay: CalendarDayDto; ev: CalendarEventDto }[] =
      [];

    for (const day of days) {
      const keptEvents: CalendarEventDto[] = [];
      let removedAny = false;

      for (const ev of day.events) {
        if (ev.loggedSession === null) {
          keptEvents.push(ev);
          continue;
        }

        const logged = ev.loggedSession;
        const prevStartTime = ev.startTime;
        const prevDuration = ev.duration;

        const loggedDurationRaw = logged.effectiveDuration;
        if (
          loggedDurationRaw !== null &&
          loggedDurationRaw !== undefined &&
          Number.isFinite(loggedDurationRaw) &&
          loggedDurationRaw > 0
        ) {
          ev.duration = Math.max(15, Math.round(loggedDurationRaw));
        }

        const loggedTitle = logged.title?.trim();
        if (loggedTitle) {
          ev.title = loggedTitle;
        }

        const pacific = isoToPacificParts(logged.datetime);
        if (pacific) {
          ev.startTime = pacific.hhmm;
          ev.startMin = pacific.minutesFromMidnight;
          ev.endMin = Math.min(1440, ev.startMin + ev.duration);

          if (pacific.date !== day.date) {
            removedAny = true;
            dirtyDates.add(day.date);
            const targetDay = dayByDate.get(pacific.date);
            if (targetDay) {
              ev.date = targetDay.date;
              ev.dayOfWeek = targetDay.dayOfWeek;
              pendingMoves.push({ targetDay, ev });
              dirtyDates.add(targetDay.date);
            }
            continue;
          }

          if (ev.startTime !== prevStartTime || ev.duration !== prevDuration) {
            dirtyDates.add(day.date);
          }
        } else if (ev.duration !== prevDuration) {
          ev.endMin = Math.min(1440, ev.startMin + ev.duration);
          dirtyDates.add(day.date);
        }

        keptEvents.push(ev);
      }

      if (removedAny) {
        day.events = keptEvents;
      }
    }

    for (const { targetDay, ev } of pendingMoves) {
      targetDay.events.push(ev);
    }

    for (const item of indexedSessions) {
      if (usedSessionIds.has(item.session.id)) continue;
      if (!item.pacific) continue;
      const targetDay = dayByDate.get(item.pacific.date);
      if (!targetDay) continue;

      const cls =
        item.session.classId !== null
          ? classById.get(item.session.classId)
          : undefined;
      const rawDuration = item.session.effectiveDuration ?? cls?.duration ?? 60;
      const duration = Math.max(
        15,
        Number.isFinite(rawDuration) && rawDuration > 0
          ? Math.round(rawDuration)
          : 60
      );
      const startMin = item.pacific.minutesFromMidnight;
      const endMin = Math.min(1440, startMin + duration);
      const savedClassName = item.session.className?.trim() || cls?.name || null;
      const title =
        item.session.title?.trim() || savedClassName || "Logged Session";

      targetDay.events.push({
        key: `logged-${item.session.id}`,
        source: cls ? "permanent" : "irregular",
        date: targetDay.date,
        dayOfWeek: targetDay.dayOfWeek,
        startTime: item.pacific.hhmm,
        startMin,
        endMin,
        duration,
        title,
        classId: item.session.classId,
        className: savedClassName,
        classType: cls?.type ?? "irregular",
        classScheduleId: item.session.classScheduleId,
        studentId: null,
        studentName: null,
        location: cls?.location ?? "online",
        enrolledCount: null,
        capacity: null,
        scheduledStudents: [],
        awayStudents: [],
        overrideId: null,
        seriesId: null,
        seriesCount: 1,
        originalDate: null,
        originalStartTime: null,
        movedFromLabel: null,
        note: null,
        outsideAvailability: !isIntervalCoveredBy(
          startMin,
          endMin,
          targetDay.effectiveAvailability
        ),
        loggedSession: toLoggedSessionDto(item.session),
      });
      dirtyDates.add(targetDay.date);
    }

    for (const date of dirtyDates) {
      const day = dayByDate.get(date);
      if (!day) continue;
      day.events.sort((a, b) =>
        a.startMin !== b.startMin
          ? a.startMin - b.startMin
          : a.title.localeCompare(b.title)
      );
      for (const ev of day.events) {
        ev.outsideAvailability = !isIntervalCoveredBy(
          ev.startMin,
          ev.endMin,
          day.effectiveAvailability
        );
      }
      const occupied: NumericInterval[] = day.events.map((ev) => ({
        startMin: ev.startMin,
        endMin: ev.endMin,
      }));
      day.availableSlots = subtractIntervals(
        day.effectiveAvailability.map((a) => ({
          startMin: a.startMin,
          endMin: a.endMin,
        })),
        occupied
      )
        .filter((iv) => iv.endMin - iv.startMin >= MIN_AVAILABLE_SLOT_MINUTES)
        .map(toTimeIntervalDto);
    }
  }

  return {
    weekStart: normalizedStart,
    weekEnd,
    rangeLabel: formatWeekRangeLabel(normalizedStart, weekEnd),
    timezoneAbbr: getPacificZoneAbbr(normalizedStart),
    todayDate: input.todayDate,
    nowMinutesFromMidnight: input.nowMinutesFromMidnight ?? 0,
    days,
  };
}
