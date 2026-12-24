"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import DbBanner from "@/components/DbBanner";
import {
  formatDurationShort,
  formatScheduleSlot,
  formatTime12h,
  formatTimeRange,
} from "@/lib/format";
import {
  addDaysToIsoDate,
  formatIsoDateShort,
  formatIsoDateWithWeekday,
  getCurrentPacificTime,
  getPacificWeekStart,
  pacificDateTimeToLocalInput,
} from "@/lib/pacific-time";
import {
  CLASS_LOCATIONS,
  CLASS_TYPE_SUGGESTIONS,
  WEEKDAYS,
  type AvailabilityOverrideDto,
  type AvailabilityOverrideKind,
  type AvailabilityRuleDto,
  type CalendarEventDto,
  type CalendarGhostEventDto,
  type ClassDto,
  type ClassLocation,
  type DatabaseStatus,
  type RefItem,
  type TimeIntervalDto,
  type WeekCalendarDto,
} from "@/lib/types";

interface Props {
  dbStatus: DatabaseStatus;
  initialCalendar: WeekCalendarDto;
  classes: ClassDto[];
  students: RefItem[];
  initialAvailabilityRules: AvailabilityRuleDto[];
}

interface PositionedCalendarEvent extends CalendarEventDto {
  colIndex: number;
  colCount: number;
}

interface RuleDraft {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
}

interface ScheduleSlotDraft {
  dayOfWeek: number;
  startTime: string;
}

interface ClassFormState {
  id: number | null;
  name: string;
  type: string;
  location: ClassLocation;
  capacity: string;
  duration: string;
  schedules: ScheduleSlotDraft[];
}

const EMPTY_CLASS_FORM: ClassFormState = {
  id: null,
  name: "",
  type: "general",
  location: "online",
  capacity: "8",
  duration: "60",
  schedules: [],
};

const HOUR_HEIGHT = 64;
const DEFAULT_MIN_HOUR = 9;
const DEFAULT_MAX_HOUR = 23;

function formatHourLabel(hour24: number): string {
  if (hour24 === 0 || hour24 === 24) return "12 AM";
  if (hour24 === 12) return "12 PM";
  return hour24 > 12 ? `${hour24 - 12} PM` : `${hour24} AM`;
}

function formatIntervalRange(startTime: string, endTime: string): string {
  const s = formatTime12h(startTime);
  const e = endTime === "24:00" ? "12:00 AM" : formatTime12h(endTime);
  const sPeriod = s.slice(-2);
  const ePeriod = e.slice(-2);
  if (sPeriod === ePeriod) {
    return `${s.slice(0, -3)} – ${e}`;
  }
  return `${s} – ${e}`;
}

function previewRepeatedDates(startDate: string, weeks: number): string {
  if (!startDate || weeks <= 1) {
    return startDate ? formatIsoDateWithWeekday(startDate) : "";
  }
  const list: string[] = [];
  for (let i = 0; i < Math.min(weeks, 4); i++) {
    list.push(formatIsoDateShort(addDaysToIsoDate(startDate, i * 7)));
  }
  if (weeks > 4) {
    const last = formatIsoDateShort(
      addDaysToIsoDate(startDate, (weeks - 1) * 7)
    );
    return `${list.join(", ")} … ${last} (${weeks} weeks)`;
  }
  return `${list.join(", ")} (${weeks} weeks)`;
}

function layoutDayEvents(
  events: CalendarEventDto[]
): PositionedCalendarEvent[] {
  if (events.length === 0) return [];

  const sorted = [...events].sort((a, b) => {
    if (a.startMin !== b.startMin) return a.startMin - b.startMin;
    return b.endMin - b.startMin - (a.endMin - a.startMin);
  });

  const positioned: PositionedCalendarEvent[] = [];
  let cluster: CalendarEventDto[] = [];
  let clusterMaxEnd = -1;

  function flushCluster() {
    if (cluster.length === 0) return;
    const colEndTimes: number[] = [];
    const assignments: { event: CalendarEventDto; colIndex: number }[] = [];

    for (const ev of cluster) {
      let assigned = -1;
      for (let i = 0; i < colEndTimes.length; i++) {
        if (colEndTimes[i] <= ev.startMin) {
          assigned = i;
          break;
        }
      }
      if (assigned === -1) {
        assigned = colEndTimes.length;
        colEndTimes.push(ev.endMin);
      } else {
        colEndTimes[assigned] = ev.endMin;
      }
      assignments.push({ event: ev, colIndex: assigned });
    }

    const colCount = Math.max(1, colEndTimes.length);
    for (const item of assignments) {
      positioned.push({
        ...item.event,
        colIndex: item.colIndex,
        colCount,
      });
    }

    cluster = [];
    clusterMaxEnd = -1;
  }

  for (const ev of sorted) {
    if (cluster.length > 0 && ev.startMin >= clusterMaxEnd) {
      flushCluster();
    }
    cluster.push(ev);
    clusterMaxEnd = Math.max(clusterMaxEnd, ev.endMin);
  }
  flushCluster();

  return positioned;
}

function getLogSessionHref(ev: CalendarEventDto): string | null {
  if (!ev.classId) return null;
  return `/sessions?classId=${ev.classId}&datetime=${encodeURIComponent(
    pacificDateTimeToLocalInput(ev.date, ev.startTime)
  )}`;
}

export default function CalendarClient({
  dbStatus,
  initialCalendar,
  classes: initialClasses,
  students: initialStudents,
  initialAvailabilityRules,
}: Props) {
  const dbReady = dbStatus.status === "connected";

  const [calendar, setCalendar] = useState<WeekCalendarDto>(initialCalendar);
  const [classes, setClasses] = useState<ClassDto[]>(initialClasses);
  const [students, setStudents] = useState<RefItem[]>(initialStudents);
  const [availabilityRules, setAvailabilityRules] = useState<
    AvailabilityRuleDto[]
  >(initialAvailabilityRules);

  const [loadingWeek, setLoadingWeek] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [showAvailable, setShowAvailable] = useState(true);
  const [showGhosts, setShowGhosts] = useState(true);
  const [typeFilter, setTypeFilter] = useState("all");

  const [nowPacific, setNowPacific] = useState<{
    date: string;
    minutesFromMidnight: number;
    hhmm: string;
  } | null>(null);

  useEffect(() => {
    const tick = () => setNowPacific(getCurrentPacificTime());
    tick();
    const id = window.setInterval(tick, 30_000);
    return () => window.clearInterval(id);
  }, []);

  // Modal state
  const [selectedEvent, setSelectedEvent] = useState<CalendarEventDto | null>(
    null
  );
  const [selectedGhost, setSelectedGhost] =
    useState<CalendarGhostEventDto | null>(null);
  const [eventMode, setEventMode] = useState<"details" | "move" | "cancel">(
    "details"
  );
  const [moveDate, setMoveDate] = useState("");
  const [moveTime, setMoveTime] = useState("16:00");
  const [moveDuration, setMoveDuration] = useState("60");
  const [moveRepeatWeeks, setMoveRepeatWeeks] = useState("1");
  const [moveNote, setMoveNote] = useState("");

  // Quick slot action state (when clicking an open slot block)
  const [slotAction, setSlotAction] = useState<{
    date: string;
    slot: TimeIntervalDto;
  } | null>(null);

  // Irregular class modal state
  const [irregularOpen, setIrregularOpen] = useState(false);
  const [editingIrregularId, setEditingIrregularId] = useState<number | null>(
    null
  );
  const [editingIrregularSeriesCount, setEditingIrregularSeriesCount] =
    useState(1);
  const [irregClassId, setIrregClassId] = useState("");
  const [irregStudentId, setIrregStudentId] = useState("");
  const [irregTitle, setIrregTitle] = useState("");
  const [irregLocation, setIrregLocation] = useState<ClassLocation>("online");
  const [irregDate, setIrregDate] = useState(initialCalendar.todayDate);
  const [irregStartTime, setIrregStartTime] = useState("16:00");
  const [irregDuration, setIrregDuration] = useState("60");
  const [irregRepeatWeeks, setIrregRepeatWeeks] = useState("1");
  const [irregNote, setIrregNote] = useState("");

  // Availability exception modal state
  const [availExOpen, setAvailExOpen] = useState(false);
  const [availExKind, setAvailExKind] =
    useState<AvailabilityOverrideKind>("available");
  const [availExDate, setAvailExDate] = useState(initialCalendar.todayDate);
  const [availExStart, setAvailExStart] = useState("19:00");
  const [availExEnd, setAvailExEnd] = useState("21:00");
  const [availExRepeatWeeks, setAvailExRepeatWeeks] = useState("1");
  const [availExNote, setAvailExNote] = useState("");

  // Weekly recurring availability rules modal state
  const [hoursModalOpen, setHoursModalOpen] = useState(false);
  const [rulesDraft, setRulesDraft] = useState<RuleDraft[]>([]);

  // Class create/edit/delete state
  const [classModalOpen, setClassModalOpen] = useState(false);
  const [classForm, setClassForm] = useState<ClassFormState>(EMPTY_CLASS_FORM);
  const [classModalError, setClassModalError] = useState<string | null>(null);
  const [deletingClassId, setDeletingClassId] = useState<number | null>(null);

  const [submitting, setSubmitting] = useState(false);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => {
      setToast((prev) => (prev === message ? null : prev));
    }, 2800);
  }, []);

  const loadWeek = useCallback(
    async (targetDateOrWeek: string, updateUrl = true) => {
      const normalized = getPacificWeekStart(targetDateOrWeek);
      setLoadingWeek(true);
      setError(null);
      try {
        const res = await fetch(`/api/calendar?week=${normalized}`, {
          cache: "no-store",
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(data.error ?? "Failed to load calendar week.");
          return;
        }
        setCalendar(data.calendar);
        setClasses(data.classes);
        setStudents(data.students);
        setAvailabilityRules(data.availabilityRules);
        if (updateUrl && typeof window !== "undefined") {
          const url = new URL(window.location.href);
          url.searchParams.set("week", normalized);
          window.history.replaceState({}, "", url.toString());
        }
      } catch {
        setError("Network error while loading calendar.");
      } finally {
        setLoadingWeek(false);
      }
    },
    []
  );

  const refreshCurrentWeek = useCallback(async () => {
    await loadWeek(calendar.weekStart, false);
  }, [calendar.weekStart, loadWeek]);

  // Compute grid hours and positioned events
  const {
    minHour,
    maxHour,
    positionedByDate,
    totalEvents,
    totalAvailableMinutes,
    weekExceptions,
  } = useMemo(() => {
    let earliest = DEFAULT_MIN_HOUR * 60;
    let latest = DEFAULT_MAX_HOUR * 60;
    let eventCount = 0;
    let availMins = 0;
    const exceptions: AvailabilityOverrideDto[] = [];
    const byDate = new Map<string, PositionedCalendarEvent[]>();

    for (const day of calendar.days) {
      for (const iv of day.effectiveAvailability) {
        earliest = Math.min(earliest, iv.startMin);
        latest = Math.max(latest, iv.endMin);
      }
      for (const slot of day.availableSlots) {
        availMins += slot.durationMin;
      }
      for (const ex of day.availabilityOverrides) {
        exceptions.push(ex);
      }

      const filteredEvents = day.events.filter((ev) => {
        if (typeFilter === "all") return true;
        if (typeFilter === "irregular") return ev.source === "irregular";
        return ev.classType?.toLowerCase() === typeFilter;
      });

      for (const ev of day.events) {
        earliest = Math.min(earliest, ev.startMin);
        latest = Math.max(latest, ev.endMin);
      }

      eventCount += filteredEvents.length;
      byDate.set(day.date, layoutDayEvents(filteredEvents));
    }

    const computedMinHour = Math.max(0, Math.floor(earliest / 60));
    const computedMaxHour = Math.min(24, Math.ceil(latest / 60));

    return {
      minHour: Math.min(DEFAULT_MIN_HOUR, computedMinHour),
      maxHour: Math.max(DEFAULT_MAX_HOUR, computedMaxHour),
      positionedByDate: byDate,
      totalEvents: eventCount,
      totalAvailableMinutes: availMins,
      weekExceptions: exceptions,
    };
  }, [calendar.days, typeFilter]);

  const hours = useMemo(() => {
    const list: number[] = [];
    for (let h = minHour; h < maxHour; h++) {
      list.push(h);
    }
    return list;
  }, [minHour, maxHour]);

  const gridHeight = hours.length * HOUR_HEIGHT;

  const isNowInWeek =
    nowPacific !== null &&
    calendar.days.some((d) => d.date === nowPacific.date);
  const isNowInTimeRange =
    nowPacific !== null &&
    nowPacific.minutesFromMidnight >= minHour * 60 &&
    nowPacific.minutesFromMidnight <= maxHour * 60;
  const nowTopPx =
    nowPacific !== null
      ? ((nowPacific.minutesFromMidnight - minHour * 60) / 60) * HOUR_HEIGHT
      : 0;

  // Handlers: open modals
  function openEventModal(ev: CalendarEventDto) {
    setError(null);
    setSelectedGhost(null);
    setSelectedEvent(ev);
    setEventMode("details");
    setMoveDate(ev.date);
    setMoveTime(ev.startTime);
    setMoveDuration(String(ev.duration));
    setMoveRepeatWeeks("1");
    setMoveNote(ev.note ?? "");
  }

  function openGhostModal(ghost: CalendarGhostEventDto) {
    setError(null);
    setSelectedEvent(null);
    setSelectedGhost(ghost);
  }

  function openIrregularModal(defaults?: {
    date?: string;
    startTime?: string;
    duration?: number;
    ev?: CalendarEventDto;
  }) {
    setError(null);
    setSlotAction(null);
    setSelectedEvent(null);
    setSelectedGhost(null);

    if (defaults?.ev) {
      const ev = defaults.ev;
      setEditingIrregularId(ev.overrideId);
      setEditingIrregularSeriesCount(ev.seriesCount);
      setIrregClassId(ev.classId ? String(ev.classId) : "");
      setIrregStudentId(ev.studentId ? String(ev.studentId) : "");
      setIrregTitle(ev.title);
      setIrregLocation(ev.location);
      setIrregDate(ev.date);
      setIrregStartTime(ev.startTime);
      setIrregDuration(String(ev.duration));
      setIrregRepeatWeeks("1");
      setIrregNote(ev.note ?? "");
    } else {
      setEditingIrregularId(null);
      setEditingIrregularSeriesCount(1);
      setIrregClassId("");
      setIrregStudentId("");
      setIrregTitle("");
      setIrregLocation("online");
      setIrregDate(defaults?.date ?? calendar.todayDate);
      setIrregStartTime(defaults?.startTime ?? "16:00");
      setIrregDuration(
        String(Math.min(60, Math.max(15, defaults?.duration ?? 60)))
      );
      setIrregRepeatWeeks("1");
      setIrregNote("");
    }
    setIrregularOpen(true);
  }

  function openAvailExceptionModal(defaults?: {
    kind?: AvailabilityOverrideKind;
    date?: string;
    startTime?: string;
    endTime?: string;
  }) {
    setError(null);
    setSlotAction(null);
    setAvailExKind(defaults?.kind ?? "available");
    setAvailExDate(defaults?.date ?? calendar.todayDate);
    setAvailExStart(defaults?.startTime ?? "19:00");
    setAvailExEnd(defaults?.endTime ?? "21:00");
    setAvailExRepeatWeeks("1");
    setAvailExNote("");
    setAvailExOpen(true);
  }

  function openWeeklyHoursModal() {
    setError(null);
    setRulesDraft(
      availabilityRules.map((r) => ({
        dayOfWeek: r.dayOfWeek,
        startTime: r.startTime,
        endTime: r.endTime,
      }))
    );
    setHoursModalOpen(true);
  }

  function openClassModal(cls?: ClassDto) {
    setError(null);
    setClassModalError(null);
    setSelectedEvent(null);
    setSelectedGhost(null);
    setSlotAction(null);
    if (cls) {
      setClassForm({
        id: cls.id,
        name: cls.name,
        type: cls.type,
        location: cls.location,
        capacity: String(cls.capacity),
        duration: String(cls.duration),
        schedules: cls.schedules.map((s) => ({
          dayOfWeek: s.dayOfWeek,
          startTime: s.startTime,
        })),
      });
    } else {
      setClassForm(EMPTY_CLASS_FORM);
    }
    setClassModalOpen(true);
  }

  function addClassScheduleSlot() {
    setClassForm((prev) => {
      const usedDays = new Set(prev.schedules.map((s) => s.dayOfWeek));
      const nextDay =
        WEEKDAYS.find((d) => !usedDays.has(d.value))?.value ?? 1;
      return {
        ...prev,
        schedules: [...prev.schedules, { dayOfWeek: nextDay, startTime: "19:00" }],
      };
    });
  }

  function updateClassScheduleSlot(
    index: number,
    patch: Partial<ScheduleSlotDraft>
  ) {
    setClassForm((prev) => ({
      ...prev,
      schedules: prev.schedules.map((slot, i) =>
        i === index ? { ...slot, ...patch } : slot
      ),
    }));
  }

  function removeClassScheduleSlot(index: number) {
    setClassForm((prev) => ({
      ...prev,
      schedules: prev.schedules.filter((_, i) => i !== index),
    }));
  }

  // Copy open slots to clipboard
  async function handleCopyOpenSlots() {
    const lines: string[] = [
      `Available Chess Coaching Slots (${calendar.rangeLabel}, ${calendar.timezoneAbbr}):`,
    ];
    let hasAny = false;
    for (const day of calendar.days) {
      if (day.availableSlots.length === 0) continue;
      hasAny = true;
      const slotsText = day.availableSlots
        .map((s) => formatIntervalRange(s.startTime, s.endTime))
        .join(", ");
      lines.push(`• ${day.shortDay} ${day.dateLabel}: ${slotsText}`);
    }
    if (!hasAny) {
      lines.push("No open time slots available this week.");
    }
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      showToast("Copied open slots to clipboard");
    } catch {
      setError("Could not access clipboard. Please copy manually from the summary below.");
    }
  }

  // API mutations
  async function handleSubmitMove(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedEvent) return;
    setSubmitting(true);
    setError(null);
    try {
      if (
        selectedEvent.source === "rescheduled" &&
        selectedEvent.overrideId !== null &&
        Number(moveRepeatWeeks) === 1
      ) {
        const res = await fetch(
          `/api/schedule-overrides/${selectedEvent.overrideId}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              targetDate: moveDate,
              targetStartTime: moveTime,
              duration: Number(moveDuration),
              note: moveNote.trim() || null,
            }),
          }
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(data.error ?? "Failed to update rescheduled class.");
          return;
        }
        setSelectedEvent(null);
        showToast("Updated temporary move");
        await refreshCurrentWeek();
        return;
      }

      if (!selectedEvent.classScheduleId || !selectedEvent.originalDate) {
        setError("Missing permanent schedule reference.");
        return;
      }

      const res = await fetch("/api/schedule-overrides", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "reschedule",
          classScheduleId: selectedEvent.classScheduleId,
          originalDate: selectedEvent.originalDate,
          targetDate: moveDate,
          targetStartTime: moveTime,
          duration: Number(moveDuration),
          repeatWeeks: Number(moveRepeatWeeks),
          note: moveNote.trim() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to reschedule class.");
        return;
      }
      setSelectedEvent(null);
      const wks = Number(moveRepeatWeeks);
      showToast(
        wks > 1
          ? `Moved ${selectedEvent.title} for ${wks} weeks`
          : `Moved ${selectedEvent.title} to ${formatIsoDateWithWeekday(moveDate)}`
      );
      await refreshCurrentWeek();
    } catch {
      setError("Network error while rescheduling class.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmitCancel(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedEvent?.classScheduleId || !selectedEvent.originalDate) return;
    setSubmitting(true);
    setError(null);
    try {
      const wks = Number(moveRepeatWeeks);
      const res = await fetch("/api/schedule-overrides", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "cancel",
          classScheduleId: selectedEvent.classScheduleId,
          originalDate: selectedEvent.originalDate,
          repeatWeeks: wks,
          note: moveNote.trim() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to cancel class occurrence.");
        return;
      }
      setSelectedEvent(null);
      showToast(
        wks > 1
          ? `Cancelled ${selectedEvent.title} for ${wks} weeks`
          : `Cancelled ${selectedEvent.title} for ${formatIsoDateShort(selectedEvent.originalDate)}`
      );
      await refreshCurrentWeek();
    } catch {
      setError("Network error while cancelling class.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteScheduleOverride(
    overrideId: number,
    scope: "single" | "series",
    successMsg: string
  ) {
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/schedule-overrides/${overrideId}?scope=${scope}`,
        { method: "DELETE" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to remove override.");
        return;
      }
      setSelectedEvent(null);
      setSelectedGhost(null);
      showToast(successMsg);
      await refreshCurrentWeek();
    } catch {
      setError("Network error while removing override.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleQuickRemoveEvent(ev: CalendarEventDto) {
    if (!dbReady || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      if (ev.source === "irregular") {
        if (ev.overrideId === null) return;
        const res = await fetch(
          `/api/schedule-overrides/${ev.overrideId}?scope=single`,
          { method: "DELETE" }
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(data.error ?? "Failed to delete irregular class.");
          return;
        }
        showToast(`Deleted ${ev.title}`);
        await refreshCurrentWeek();
        return;
      }

      if (ev.classScheduleId && ev.originalDate) {
        const res = await fetch("/api/schedule-overrides", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: "cancel",
            classScheduleId: ev.classScheduleId,
            originalDate: ev.originalDate,
            repeatWeeks: 1,
            note: null,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(data.error ?? "Failed to cancel class occurrence.");
          return;
        }
        showToast(
          `Cancelled ${ev.title} for ${formatIsoDateShort(ev.originalDate)}`
        );
        await refreshCurrentWeek();
        return;
      }

      if (ev.overrideId !== null) {
        const res = await fetch(
          `/api/schedule-overrides/${ev.overrideId}?scope=single`,
          { method: "DELETE" }
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(data.error ?? "Failed to remove class occurrence.");
          return;
        }
        showToast(`Removed ${ev.title}`);
        await refreshCurrentWeek();
      }
    } catch {
      setError("Network error while updating class occurrence.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmitIrregular(
    e: React.FormEvent,
    editScope: "single" | "series" = "single"
  ) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const payload = {
        kind: "irregular" as const,
        classId: irregClassId ? Number(irregClassId) : null,
        studentId: irregStudentId ? Number(irregStudentId) : null,
        title: irregTitle.trim() || null,
        location: irregLocation,
        targetDate: irregDate,
        targetStartTime: irregStartTime,
        duration: Number(irregDuration),
        note: irregNote.trim() || null,
      };

      const res =
        editingIrregularId !== null
          ? await fetch(
              `/api/schedule-overrides/${editingIrregularId}?scope=${editScope}`,
              {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  classId: payload.classId,
                  studentId: payload.studentId,
                  title: payload.title,
                  location: payload.location,
                  targetDate: payload.targetDate,
                  targetStartTime: payload.targetStartTime,
                  duration: payload.duration,
                  note: payload.note,
                }),
              }
            )
          : await fetch("/api/schedule-overrides", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                ...payload,
                repeatWeeks: Number(irregRepeatWeeks),
              }),
            });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to save irregular class.");
        return;
      }
      setIrregularOpen(false);
      const wks = Number(irregRepeatWeeks);
      showToast(
        editingIrregularId !== null
          ? editScope === "series"
            ? "Updated irregular class series"
            : "Updated irregular class"
          : wks > 1
            ? `Scheduled irregular class for ${wks} weeks`
            : "Scheduled irregular class"
      );
      await refreshCurrentWeek();
    } catch {
      setError("Network error while saving irregular class.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmitAvailException(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const wks = Number(availExRepeatWeeks);
      const res = await fetch("/api/availability-overrides", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          date: availExDate,
          startTime: availExStart,
          endTime: availExEnd,
          kind: availExKind,
          repeatWeeks: wks,
          note: availExNote.trim() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to save availability exception.");
        return;
      }
      showToast(
        availExKind === "available"
          ? `Opened extra time (${wks}w)`
          : `Blocked time (${wks}w)`
      );
      setAvailExNote("");
      await refreshCurrentWeek();
    } catch {
      setError("Network error while saving availability exception.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteAvailException(
    id: number,
    scope: "single" | "series"
  ) {
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/availability-overrides/${id}?scope=${scope}`,
        { method: "DELETE" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to remove availability exception.");
        return;
      }
      showToast(
        scope === "series"
          ? "Removed availability exception series"
          : "Removed availability exception"
      );
      await refreshCurrentWeek();
    } catch {
      setError("Network error while removing availability exception.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSaveWeeklyHours(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/availability-rules", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rules: rulesDraft }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to save weekly hours.");
        return;
      }
      setHoursModalOpen(false);
      showToast("Saved weekly coaching hours");
      await refreshCurrentWeek();
    } catch {
      setError("Network error while saving weekly hours.");
    } finally {
      setSubmitting(false);
    }
  }

  function addDraftRule(dayOfWeek: number) {
    setRulesDraft((prev) => [
      ...prev,
      { dayOfWeek, startTime: "09:00", endTime: "17:00" },
    ]);
  }

  function updateDraftRule(index: number, patch: Partial<RuleDraft>) {
    setRulesDraft((prev) =>
      prev.map((r, i) => (i === index ? { ...r, ...patch } : r))
    );
  }

  function removeDraftRule(index: number) {
    setRulesDraft((prev) => prev.filter((_, i) => i !== index));
  }

  async function handleSubmitClass(e: React.FormEvent) {
    e.preventDefault();
    setClassModalError(null);
    setSubmitting(true);
    try {
      const payload = {
        name: classForm.name.trim(),
        type: classForm.type.trim(),
        location: classForm.location,
        capacity: Number(classForm.capacity),
        duration: Number(classForm.duration),
        schedules: classForm.schedules.map((s) => ({
          dayOfWeek: Number(s.dayOfWeek),
          startTime: s.startTime,
        })),
      };
      const url =
        classForm.id === null ? "/api/classes" : `/api/classes/${classForm.id}`;
      const method = classForm.id === null ? "POST" : "PATCH";
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setClassModalError(data.error ?? "Failed to save class.");
        return;
      }
      setClassModalOpen(false);
      showToast(
        classForm.id === null
          ? `Created class "${payload.name}"`
          : `Updated class "${payload.name}"`
      );
      await refreshCurrentWeek();
    } catch {
      setClassModalError("Network error while saving class.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteClass(cls: ClassDto) {
    const confirmed = window.confirm(
      `Delete class "${cls.name}"? Enrolled students will be unassigned and past sessions will keep their attendance records.`
    );
    if (!confirmed) return;

    setDeletingClassId(cls.id);
    setError(null);
    try {
      const res = await fetch(`/api/classes/${cls.id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to delete class.");
        return;
      }
      showToast(`Deleted class "${cls.name}"`);
      await refreshCurrentWeek();
    } catch {
      setError("Network error while deleting class.");
    } finally {
      setDeletingClassId(null);
    }
  }

  return (
    <div className="section-stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="page-title">Weekly Calendar</h1>
          <p className="page-subtitle">
            Sunday–Saturday schedule in Pacific Time (America/Los_Angeles ·{" "}
            <strong>{calendar.timezoneAbbr}</strong>) with live available slots.
          </p>
        </div>
        <div className="cal-header-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={!dbReady}
            onClick={openWeeklyHoursModal}
          >
            Weekly Hours
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={!dbReady}
            onClick={() => openAvailExceptionModal()}
          >
            + Availability Exception
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleCopyOpenSlots}
          >
            Copy Open Slots
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={!dbReady}
            onClick={() => openIrregularModal()}
          >
            + Pre-schedule Class
          </button>
        </div>
      </div>

      <DbBanner dbStatus={dbStatus} />

      {error && (
        <div className="banner banner-err" role="alert" style={{ marginBottom: 0 }}>
          <span>{error}</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setError(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {toast && (
        <div className="banner banner-ok" role="status" style={{ marginBottom: 0 }}>
          <span>{toast}</span>
        </div>
      )}

      <section className="card">
        <div className="cal-toolbar">
          <div className="cal-nav-group">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={loadingWeek}
              onClick={() => loadWeek(addDaysToIsoDate(calendar.weekStart, -7))}
            >
              ← Prev
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={loadingWeek}
              onClick={() => loadWeek(calendar.todayDate)}
            >
              Today
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={loadingWeek}
              onClick={() => loadWeek(addDaysToIsoDate(calendar.weekStart, 7))}
            >
              Next →
            </button>
            <label htmlFor="cal-jump-date" className="sr-only">
              Jump to date
            </label>
            <input
              id="cal-jump-date"
              type="date"
              className="input cal-date-input tabular"
              value={calendar.weekStart}
              onChange={(e) => {
                if (e.target.value) loadWeek(e.target.value);
              }}
            />
            <div className="cal-range-title">
              <span>{calendar.rangeLabel}</span>
              <span className="badge badge-neutral tabular">
                {calendar.timezoneAbbr}
              </span>
              {loadingWeek && (
                <span className="cal-loading-text">Loading…</span>
              )}
            </div>
          </div>

          <div className="cal-filter-group">
            <label className="cal-toggle">
              <input
                type="checkbox"
                checked={showAvailable}
                onChange={(e) => setShowAvailable(e.target.checked)}
              />
              <span>Available slots</span>
            </label>
            <label className="cal-toggle">
              <input
                type="checkbox"
                checked={showGhosts}
                onChange={(e) => setShowGhosts(e.target.checked)}
              />
              <span>Moved / cancelled</span>
            </label>
            <label htmlFor="cal-type-filter" className="sr-only">
              Filter by class type
            </label>
            <select
              id="cal-type-filter"
              className="select cal-type-select"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
            >
              <option value="all">All types</option>
              <option value="general">General</option>
              <option value="endgame">Endgame</option>
              <option value="middlegame">Middlegame</option>
              <option value="irregular">Irregular only</option>
            </select>
          </div>
        </div>

        <div className="cal-legend-bar">
          <div className="week-legend">
            <span className="week-legend-item">
              <span className="week-legend-dot week-legend-dot-online" />
              Permanent
            </span>
            <span className="week-legend-item">
              <span className="week-legend-dot cal-dot-moved" />
              Temp moved
            </span>
            <span className="week-legend-item">
              <span className="week-legend-dot cal-dot-irregular" />
              Irregular
            </span>
            <span className="week-legend-item">
              <span className="week-legend-dot cal-dot-available" />
              Available
            </span>
            <span className="week-legend-item">
              <span className="week-legend-dot cal-dot-unavailable" />
              Unavailable
            </span>
          </div>
          <div className="cal-stats tabular">
            <span>{totalEvents} classes</span>
            <span>·</span>
            <span>{formatDurationShort(totalAvailableMinutes)} open</span>
          </div>
        </div>

        <div className="week-grid-wrap">
          <div className="week-grid cal-week-grid">
            <div className="week-head-row">
              <div className="week-time-head cal-time-head">
                {calendar.timezoneAbbr}
              </div>
              {calendar.days.map((day) => {
                const count = (positionedByDate.get(day.date) ?? []).length;
                return (
                  <div
                    key={day.date}
                    className={`week-day-head cal-day-head${
                      day.isToday ? " cal-day-head-today" : ""
                    }`}
                  >
                    <div className="cal-day-head-labels">
                      <span className="week-day-short">{day.shortDay}</span>
                      <span className="cal-day-date tabular">
                        {day.dateLabel}
                      </span>
                    </div>
                    {count > 0 && (
                      <span className="week-day-count tabular">{count}</span>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="week-body" style={{ height: gridHeight }}>
              <div className="week-time-col" aria-hidden="true">
                {hours.map((hour, idx) => (
                  <div
                    key={hour}
                    className="week-time-slot"
                    style={{ height: HOUR_HEIGHT }}
                  >
                    <span
                      className={`week-time-label tabular${
                        idx === 0 ? " week-time-label-first" : ""
                      }`}
                    >
                      {formatHourLabel(hour)}
                    </span>
                  </div>
                ))}
                {isNowInWeek && isNowInTimeRange && nowPacific && (
                  <span
                    className="cal-now-time-badge tabular"
                    style={{ top: nowTopPx }}
                  >
                    {formatTime12h(nowPacific.hhmm)}
                  </span>
                )}
              </div>

              {calendar.days.map((day) => {
                const dayEvents = positionedByDate.get(day.date) ?? [];
                return (
                  <div
                    key={day.date}
                    className={`week-day-col cal-day-col-unavail${
                      day.isToday ? " cal-day-col-today" : ""
                    }`}
                  >
                    {/* Layer 1: Effective open availability backdrop */}
                    {day.effectiveAvailability.map((iv, idx) => {
                      const topPx =
                        ((iv.startMin - minHour * 60) / 60) * HOUR_HEIGHT;
                      const heightPx =
                        ((iv.endMin - iv.startMin) / 60) * HOUR_HEIGHT;
                      return (
                        <div
                          key={`avail-bg-${idx}`}
                          className="cal-avail-backdrop"
                          style={{ top: topPx, height: heightPx }}
                        />
                      );
                    })}

                    {/* Hour grid lines */}
                    {hours.map((hour) => (
                      <div
                        key={hour}
                        className="week-hour-cell cal-hour-cell"
                        style={{ height: HOUR_HEIGHT }}
                      />
                    ))}

                    {/* Layer 2: Clickable free available slots */}
                    {showAvailable &&
                      day.availableSlots.map((slot, idx) => {
                        const topPx =
                          ((slot.startMin - minHour * 60) / 60) * HOUR_HEIGHT;
                        const heightPx =
                          ((slot.endMin - slot.startMin) / 60) * HOUR_HEIGHT;
                        const compact = heightPx < 40;
                        return (
                          <button
                            key={`free-${idx}`}
                            type="button"
                            className={`cal-avail-slot${
                              compact ? " cal-avail-slot-compact" : ""
                            }`}
                            style={{
                              top: topPx + 1,
                              height: Math.max(18, heightPx - 2),
                            }}
                            title={`Available ${formatIntervalRange(
                              slot.startTime,
                              slot.endTime
                            )} (${formatDurationShort(
                              slot.durationMin
                            )}). Click to pre-schedule or block.`}
                            onClick={() => setSlotAction({ date: day.date, slot })}
                          >
                            <span className="cal-avail-slot-text tabular">
                              {compact
                                ? `${formatDurationShort(slot.durationMin)} free`
                                : `${formatIntervalRange(
                                    slot.startTime,
                                    slot.endTime
                                  )} · ${formatDurationShort(
                                    slot.durationMin
                                  )} free`}
                            </span>
                          </button>
                        );
                      })}

                    {/* Layer 3: Non-blocking moved-away / cancelled ghost markers */}
                    {showGhosts &&
                      day.ghostEvents.map((ghost) => {
                        const topPx =
                          ((ghost.startMin - minHour * 60) / 60) * HOUR_HEIGHT;
                        return (
                          <button
                            key={ghost.key}
                            type="button"
                            className={`cal-ghost${
                              ghost.kind === "cancelled"
                                ? " cal-ghost-cancelled"
                                : ""
                            }`}
                            style={{ top: topPx + 2 }}
                            title={
                              ghost.kind === "cancelled"
                                ? `${ghost.className} cancelled on ${day.dateLabel}. Click to restore.`
                                : `${ghost.className} moved to ${ghost.movedToLabel}. Click to revert.`
                            }
                            onClick={() => openGhostModal(ghost)}
                          >
                            <span className="cal-ghost-label">
                              {ghost.kind === "cancelled"
                                ? `${ghost.className} cancelled`
                                : `${ghost.className} → ${ghost.movedToLabel}`}
                            </span>
                          </button>
                        );
                      })}

                    {/* Layer 4: Scheduled events */}
                    {dayEvents.map((ev) => {
                      const topPx =
                        ((ev.startMin - minHour * 60) / 60) * HOUR_HEIGHT;
                      const heightPx = Math.max(
                        30,
                        ((ev.endMin - ev.startMin) / 60) * HOUR_HEIGHT - 2
                      );
                      const widthPct = 100 / ev.colCount;
                      const leftPct = ev.colIndex * widthPct;
                      const timeLabel = formatTimeRange(
                        ev.startTime,
                        ev.duration
                      );
                      const sourceClass =
                        ev.source === "rescheduled"
                          ? "week-event-rescheduled"
                          : ev.source === "irregular"
                            ? "week-event-irregular"
                            : ev.location === "online"
                              ? "week-event-online"
                              : "week-event-inperson";
                      const ultraCompact = heightPx < 42;
                      const logSessionHref = getLogSessionHref(ev);

                      return (
                        <div
                          key={ev.key}
                          role="button"
                          tabIndex={0}
                          onClick={() => openEventModal(ev)}
                          onKeyDown={(e) => {
                            if (
                              e.target === e.currentTarget &&
                              (e.key === "Enter" || e.key === " ")
                            ) {
                              e.preventDefault();
                              openEventModal(ev);
                            }
                          }}
                          className={`week-event ${sourceClass}${
                            ultraCompact ? " cal-event-compact" : ""
                          }${logSessionHref ? " cal-event-has-log" : ""}`}
                          style={{
                            top: topPx + 1,
                            height: heightPx,
                            left: `calc(${leftPct}% + 3px)`,
                            width: `calc(${widthPct}% - 6px)`,
                          }}
                          title={`${ev.title} — ${day.shortDay} ${day.dateLabel}, ${timeLabel}${
                            ev.outsideAvailability
                              ? " (outside usual hours)"
                              : ""
                          }${
                            ev.movedFromLabel
                              ? ` (moved from ${ev.movedFromLabel})`
                              : ""
                          }. Click for options.`}
                        >
                          <button
                            type="button"
                            className="cal-event-action-btn cal-event-action-x"
                            disabled={!dbReady || submitting}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleQuickRemoveEvent(ev);
                            }}
                            title={
                              ev.source === "irregular"
                                ? `Delete ${ev.title}`
                                : `Cancel ${ev.title} on ${day.dateLabel}`
                            }
                            aria-label={
                              ev.source === "irregular"
                                ? `Delete ${ev.title}`
                                : `Cancel ${ev.title} on ${day.dateLabel}`
                            }
                          >
                            <svg
                              width="10"
                              height="10"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.2"
                              strokeLinecap="round"
                              aria-hidden="true"
                            >
                              <path d="M4 4l8 8M12 4l-8 8" />
                            </svg>
                          </button>

                          {logSessionHref && (
                            <Link
                              href={logSessionHref}
                              className="cal-event-action-btn cal-event-action-check"
                              onClick={(e) => e.stopPropagation()}
                              title={`Log session for ${ev.title}`}
                              aria-label={`Log session for ${ev.title} on ${day.dateLabel}`}
                            >
                              <svg
                                width="10"
                                height="10"
                                viewBox="0 0 16 16"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2.2"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                              >
                                <path d="M3 8.5l3.5 3.5L13 4.5" />
                              </svg>
                            </Link>
                          )}

                          <div className="cal-event-content">
                            {ultraCompact ? (
                              <div className="cal-event-inline">
                                <span className="week-event-title cal-inline-title">
                                  {ev.title}
                                </span>
                                <span className="week-event-time tabular">
                                  {formatTime12h(ev.startTime)}
                                </span>
                              </div>
                            ) : (
                              <>
                                <div className="week-event-top">
                                  <span className="week-event-time tabular">
                                    {timeLabel}
                                  </span>
                                  {ev.source === "rescheduled" && (
                                    <span className="cal-pill cal-pill-moved">
                                      Moved
                                    </span>
                                  )}
                                  {ev.source === "irregular" && (
                                    <span className="cal-pill cal-pill-irregular">
                                      Irreg
                                    </span>
                                  )}
                                  {ev.source === "permanent" &&
                                    ev.outsideAvailability && (
                                      <span
                                        className="cal-pill cal-pill-outside"
                                        title="Overlaps unavailable / break hours"
                                      >
                                        Off-hr
                                      </span>
                                    )}
                                </div>
                                <div className="week-event-title">
                                  {ev.title}
                                </div>
                                {heightPx >= 66 && (
                                  <div className="week-event-meta">
                                    {ev.source === "rescheduled" &&
                                    ev.movedFromLabel
                                      ? `from ${ev.movedFromLabel}`
                                      : ev.source === "irregular" &&
                                          ev.studentName
                                        ? ev.studentName
                                        : `${ev.classType ?? "class"} · ${ev.location}`}
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    {/* Layer 5: Current time indicator line */}
                    {nowPacific &&
                      day.date === nowPacific.date &&
                      isNowInTimeRange && (
                        <div
                          className="cal-now-line"
                          style={{ top: nowTopPx }}
                          aria-label={`Current time ${formatTime12h(
                            nowPacific.hhmm
                          )} ${calendar.timezoneAbbr}`}
                        >
                          <span className="cal-now-dot" />
                        </div>
                      )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* Open Slots & Availability Exceptions Summary */}
      <section className="card card-padded">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
            flexWrap: "wrap",
            marginBottom: 12,
          }}
        >
          <div>
            <h2 className="card-title">Open Slots This Week</h2>
            <p className="card-subtitle">
              Click any open slot to pre-schedule an irregular class.
            </p>
          </div>
          {weekExceptions.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => openAvailExceptionModal()}
            >
              Manage {weekExceptions.length} exception
              {weekExceptions.length === 1 ? "" : "s"}
            </button>
          )}
        </div>

        <div className="cal-summary-grid">
          {calendar.days.map((day) => (
            <div key={`sum-${day.date}`} className="cal-summary-day">
              <div className="cal-summary-day-head">
                <strong>
                  {day.shortDay} {day.dateLabel}
                </strong>
                {day.isToday && (
                  <span className="badge badge-green">Today</span>
                )}
              </div>
              {day.availableSlots.length === 0 ? (
                <span className="sub-text">No open slots</span>
              ) : (
                <div className="chips">
                  {day.availableSlots.map((slot, idx) => (
                    <button
                      key={`sum-slot-${idx}`}
                      type="button"
                      className="cal-summary-chip tabular"
                      onClick={() =>
                        openIrregularModal({
                          date: day.date,
                          startTime: slot.startTime,
                          duration: Math.min(60, slot.durationMin),
                        })
                      }
                    >
                      {formatIntervalRange(slot.startTime, slot.endTime)} (
                      {formatDurationShort(slot.durationMin)})
                    </button>
                  ))}
                </div>
              )}
              {day.availabilityOverrides.length > 0 && (
                <div className="cal-summary-ex-list">
                  {day.availabilityOverrides.map((ex) => (
                    <span
                      key={ex.id}
                      className={`badge ${
                        ex.kind === "available" ? "badge-green" : "badge-warn"
                      } tabular`}
                    >
                      {ex.kind === "available" ? "+" : "−"}{" "}
                      {formatIntervalRange(ex.startTime, ex.endTime)}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* All Classes Management Table */}
      <section id="all-classes" className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">All Classes</h2>
            <span className="card-subtitle tabular">
              {classes.length} class{classes.length === 1 ? "" : "es"}
            </span>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={!dbReady}
            onClick={() => openClassModal()}
          >
            + Add Class
          </button>
        </div>
        {classes.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-title">No classes yet</div>
            <p className="empty-state-desc">
              Create your first class (e.g. general, endgame, middlegame,
              online or in person) to assign students and log sessions.
            </p>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!dbReady}
              onClick={() => openClassModal()}
            >
              + Add Class
            </button>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Typical Schedule</th>
                  <th>Type</th>
                  <th>Location</th>
                  <th className="text-right">Enrolled / Capacity</th>
                  <th className="text-right">Duration</th>
                  <th className="text-right">Sessions</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {classes.map((cls) => {
                  const full = cls.enrolledCount >= cls.capacity;
                  return (
                    <tr key={cls.id}>
                      <td>
                        <strong>{cls.name}</strong>
                      </td>
                      <td>
                        {cls.schedules.length === 0 ? (
                          <span className="badge badge-neutral">Flexible</span>
                        ) : (
                          <div className="chips">
                            {cls.schedules.map((s) => (
                              <span
                                key={s.id}
                                className="badge badge-brass tabular"
                              >
                                {formatScheduleSlot(s)}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td>
                        <span className="badge badge-green">{cls.type}</span>
                      </td>
                      <td>
                        <span
                          className={`badge ${
                            cls.location === "online"
                              ? "badge-info"
                              : "badge-neutral"
                          }`}
                        >
                          {cls.location}
                        </span>
                      </td>
                      <td className="text-right tabular">
                        <span
                          className={`badge ${
                            full ? "badge-warn" : "badge-neutral"
                          }`}
                        >
                          {cls.enrolledCount} / {cls.capacity}
                        </span>
                      </td>
                      <td className="text-right tabular">{cls.duration} min</td>
                      <td className="text-right tabular">{cls.sessionCount}</td>
                      <td>
                        <div className="table-actions">
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={!dbReady}
                            onClick={() => openClassModal(cls)}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            disabled={!dbReady || deletingClassId === cls.id}
                            onClick={() => handleDeleteClass(cls)}
                          >
                            {deletingClassId === cls.id ? "…" : "Delete"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Quick Action Modal when clicking an Available Slot */}
      {slotAction && (
        <div
          className="modal-backdrop"
          onClick={() => setSlotAction(null)}
        >
          <div
            className="modal-panel"
            style={{ maxWidth: 420 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h2 className="modal-title">Open Time Slot</h2>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setSlotAction(null)}
              >
                Close
              </button>
            </div>
            <div className="modal-body section-stack">
              <div>
                <strong>{formatIsoDateWithWeekday(slotAction.date)}</strong>
                <div className="sub-text tabular" style={{ marginTop: 2 }}>
                  {formatIntervalRange(
                    slotAction.slot.startTime,
                    slotAction.slot.endTime
                  )}{" "}
                  · {formatDurationShort(slotAction.slot.durationMin)} available
                  ({calendar.timezoneAbbr})
                </div>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() =>
                    openIrregularModal({
                      date: slotAction.date,
                      startTime: slotAction.slot.startTime,
                      duration: Math.min(60, slotAction.slot.durationMin),
                    })
                  }
                >
                  Pre-schedule Irregular Class Here
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() =>
                    openAvailExceptionModal({
                      kind: "unavailable",
                      date: slotAction.date,
                      startTime: slotAction.slot.startTime,
                      endTime: slotAction.slot.endTime,
                    })
                  }
                >
                  Block This Time (Unavailable)
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Event Detail / Reschedule / Cancel Modal */}
      {selectedEvent && (
        <div
          className="modal-backdrop"
          onClick={() => setSelectedEvent(null)}
        >
          <div
            className="modal-panel"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <h2 className="modal-title">{selectedEvent.title}</h2>
                <div className="sub-text tabular">
                  {formatIsoDateWithWeekday(selectedEvent.date)} ·{" "}
                  {formatTimeRange(
                    selectedEvent.startTime,
                    selectedEvent.duration
                  )}{" "}
                  ({calendar.timezoneAbbr})
                </div>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setSelectedEvent(null)}
              >
                Close
              </button>
            </div>
            <div className="modal-body section-stack">
              <div className="chips">
                <span
                  className={`badge ${
                    selectedEvent.source === "rescheduled"
                      ? "badge-brass"
                      : selectedEvent.source === "irregular"
                        ? "cal-badge-irregular"
                        : "badge-info"
                  }`}
                >
                  {selectedEvent.source === "rescheduled"
                    ? "Temporarily moved"
                    : selectedEvent.source === "irregular"
                      ? "Irregular class"
                      : "Permanent weekly slot"}
                </span>
                <span className="badge badge-neutral">
                  {selectedEvent.location}
                </span>
                <span className="badge badge-neutral tabular">
                  {selectedEvent.duration} min
                </span>
                {selectedEvent.outsideAvailability && (
                  <span className="badge badge-warn">
                    Outside usual availability
                  </span>
                )}
                {selectedEvent.seriesCount > 1 && (
                  <span className="badge badge-neutral tabular">
                    Series ({selectedEvent.seriesCount} weeks)
                  </span>
                )}
              </div>

              {selectedEvent.movedFromLabel && (
                <p className="sub-text">
                  Moved from <strong>{selectedEvent.movedFromLabel}</strong>.
                  The original slot is automatically shown as open.
                </p>
              )}
              {selectedEvent.studentName && (
                <p className="sub-text">
                  Student: <strong>{selectedEvent.studentName}</strong>
                </p>
              )}
              {selectedEvent.note && (
                <p className="sub-text">Note: {selectedEvent.note}</p>
              )}

              {eventMode === "details" && (
                <div className="cal-modal-actions">
                  {(selectedEvent.source === "permanent" ||
                    selectedEvent.source === "rescheduled") && (
                    <>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => setEventMode("move")}
                      >
                        {selectedEvent.source === "rescheduled"
                          ? "Change Move Time"
                          : "Temp Move (1–12 wks)"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => setEventMode("cancel")}
                      >
                        Cancel Occurrence
                      </button>
                    </>
                  )}

                  {selectedEvent.source === "rescheduled" &&
                    selectedEvent.overrideId !== null && (
                      <>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={submitting}
                          onClick={() =>
                            handleDeleteScheduleOverride(
                              selectedEvent.overrideId!,
                              "single",
                              `Reverted ${selectedEvent.title} to permanent time`
                            )
                          }
                        >
                          Revert This Week
                        </button>
                        {selectedEvent.seriesCount > 1 && (
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            disabled={submitting}
                            onClick={() =>
                              handleDeleteScheduleOverride(
                                selectedEvent.overrideId!,
                                "series",
                                `Reverted all ${selectedEvent.seriesCount} moved weeks`
                              )
                            }
                          >
                            Revert All {selectedEvent.seriesCount} Weeks
                          </button>
                        )}
                      </>
                    )}

                  {selectedEvent.source === "irregular" &&
                    selectedEvent.overrideId !== null && (
                      <>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => openIrregularModal({ ev: selectedEvent })}
                        >
                          Edit Irregular Class
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={submitting}
                          onClick={() =>
                            handleDeleteScheduleOverride(
                              selectedEvent.overrideId!,
                              "single",
                              "Deleted irregular class"
                            )
                          }
                        >
                          Delete This Week
                        </button>
                        {selectedEvent.seriesCount > 1 && (
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            disabled={submitting}
                            onClick={() =>
                              handleDeleteScheduleOverride(
                                selectedEvent.overrideId!,
                                "series",
                                `Deleted all ${selectedEvent.seriesCount} irregular classes`
                              )
                            }
                          >
                            Delete All {selectedEvent.seriesCount} Weeks
                          </button>
                        )}
                      </>
                    )}

                  {(() => {
                    const href = getLogSessionHref(selectedEvent);
                    if (!href) return null;
                    return (
                      <Link href={href} className="btn btn-secondary btn-sm">
                        Log Session →
                      </Link>
                    );
                  })()}

                  {selectedEvent.source === "permanent" &&
                    selectedEvent.classId !== null && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={!dbReady}
                        onClick={() => {
                          const cls = classes.find(
                            (c) => c.id === selectedEvent.classId
                          );
                          if (cls) openClassModal(cls);
                        }}
                      >
                        Edit Permanent Class
                      </button>
                    )}
                </div>
              )}

              {eventMode === "move" && (
                <form onSubmit={handleSubmitMove} className="section-stack">
                  <div className="form-grid-2">
                    <div className="form-field">
                      <label htmlFor="move-date" className="form-label">
                        New Date *
                      </label>
                      <input
                        id="move-date"
                        type="date"
                        required
                        className="input tabular"
                        value={moveDate}
                        onChange={(e) => setMoveDate(e.target.value)}
                      />
                    </div>
                    <div className="form-field">
                      <label htmlFor="move-time" className="form-label">
                        New Start Time ({calendar.timezoneAbbr}) *
                      </label>
                      <input
                        id="move-time"
                        type="time"
                        step={60}
                        required
                        className="input tabular"
                        value={moveTime}
                        onChange={(e) => setMoveTime(e.target.value)}
                      />
                    </div>
                    <div className="form-field">
                      <label htmlFor="move-dur" className="form-label">
                        Duration (min) *
                      </label>
                      <input
                        id="move-dur"
                        type="number"
                        min={15}
                        max={480}
                        required
                        className="input tabular"
                        value={moveDuration}
                        onChange={(e) => setMoveDuration(e.target.value)}
                      />
                    </div>
                    <div className="form-field">
                      <label htmlFor="move-weeks" className="form-label">
                        Repeat Weeks (1–12)
                      </label>
                      <input
                        id="move-weeks"
                        type="number"
                        min={1}
                        max={12}
                        required
                        className="input tabular"
                        value={moveRepeatWeeks}
                        onChange={(e) => setMoveRepeatWeeks(e.target.value)}
                      />
                    </div>
                    <div className="form-field form-field-full">
                      <label htmlFor="move-note" className="form-label">
                        Note
                      </label>
                      <input
                        id="move-note"
                        type="text"
                        className="input"
                        placeholder="e.g. Tournament weekend switch"
                        value={moveNote}
                        onChange={(e) => setMoveNote(e.target.value)}
                      />
                      <span className="form-hint">
                        Applies to:{" "}
                        {previewRepeatedDates(moveDate, Number(moveRepeatWeeks))}
                      </span>
                    </div>
                  </div>
                  <div className="form-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setEventMode("details")}
                    >
                      Back
                    </button>
                    <button
                      type="submit"
                      className="btn btn-primary btn-sm"
                      disabled={submitting}
                    >
                      {submitting ? "Saving…" : "Confirm Temporary Move"}
                    </button>
                  </div>
                </form>
              )}

              {eventMode === "cancel" && (
                <form onSubmit={handleSubmitCancel} className="section-stack">
                  <div className="form-grid-2">
                    <div className="form-field">
                      <label htmlFor="cancel-weeks" className="form-label">
                        Cancel Weeks (1–12)
                      </label>
                      <input
                        id="cancel-weeks"
                        type="number"
                        min={1}
                        max={12}
                        required
                        className="input tabular"
                        value={moveRepeatWeeks}
                        onChange={(e) => setMoveRepeatWeeks(e.target.value)}
                      />
                    </div>
                    <div className="form-field">
                      <label htmlFor="cancel-note" className="form-label">
                        Note
                      </label>
                      <input
                        id="cancel-note"
                        type="text"
                        className="input"
                        placeholder="e.g. Holiday break"
                        value={moveNote}
                        onChange={(e) => setMoveNote(e.target.value)}
                      />
                    </div>
                  </div>
                  <p className="form-hint">
                    Cancels:{" "}
                    {previewRepeatedDates(
                      selectedEvent.originalDate ?? selectedEvent.date,
                      Number(moveRepeatWeeks)
                    )}
                    . These time slots will open up automatically as available.
                  </p>
                  <div className="form-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setEventMode("details")}
                    >
                      Back
                    </button>
                    <button
                      type="submit"
                      className="btn btn-danger btn-sm"
                      disabled={submitting}
                    >
                      {submitting ? "Cancelling…" : "Confirm Cancellation"}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Ghost Event Modal (Restore moved-away / cancelled permanent class) */}
      {selectedGhost && (
        <div
          className="modal-backdrop"
          onClick={() => setSelectedGhost(null)}
        >
          <div
            className="modal-panel"
            style={{ maxWidth: 460 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <h2 className="modal-title">{selectedGhost.className}</h2>
                <div className="sub-text tabular">
                  Original slot: {formatIsoDateWithWeekday(selectedGhost.date)}{" "}
                  · {formatTimeRange(selectedGhost.startTime, selectedGhost.duration)}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setSelectedGhost(null)}
              >
                Close
              </button>
            </div>
            <div className="modal-body section-stack">
              <p className="sub-text">
                {selectedGhost.kind === "cancelled"
                  ? "This permanent occurrence was cancelled."
                  : `This permanent occurrence was moved to ${selectedGhost.movedToLabel}.`}
                {selectedGhost.seriesCount > 1
                  ? ` Part of a ${selectedGhost.seriesCount}-week series.`
                  : ""}
              </p>
              {selectedGhost.note && (
                <p className="sub-text">Note: {selectedGhost.note}</p>
              )}
              <div className="cal-modal-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={submitting}
                  onClick={() =>
                    handleDeleteScheduleOverride(
                      selectedGhost.overrideId,
                      "single",
                      `Restored ${selectedGhost.className} on ${formatIsoDateShort(
                        selectedGhost.date
                      )}`
                    )
                  }
                >
                  Restore This Week
                </button>
                {selectedGhost.seriesCount > 1 && (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={submitting}
                    onClick={() =>
                      handleDeleteScheduleOverride(
                        selectedGhost.overrideId,
                        "series",
                        `Restored all ${selectedGhost.seriesCount} weeks of ${selectedGhost.className}`
                      )
                    }
                  >
                    Restore All {selectedGhost.seriesCount} Weeks
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Pre-schedule / Edit Irregular Class Modal */}
      {irregularOpen && (
        <div
          className="modal-backdrop"
          onClick={() => setIrregularOpen(false)}
        >
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">
                {editingIrregularId !== null
                  ? "Edit Irregular Class"
                  : "Pre-schedule Irregular Class"}
              </h2>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setIrregularOpen(false)}
              >
                Close
              </button>
            </div>
            <form
              className="modal-body section-stack"
              onSubmit={(e) => handleSubmitIrregular(e, "single")}
            >
              <div className="form-grid-2">
                <div className="form-field">
                  <label htmlFor="irreg-student" className="form-label">
                    Student (optional)
                  </label>
                  <select
                    id="irreg-student"
                    className="select"
                    value={irregStudentId}
                    onChange={(e) => setIrregStudentId(e.target.value)}
                  >
                    <option value="">None / Group</option>
                    {students.map((st) => (
                      <option key={st.id} value={String(st.id)}>
                        {st.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="form-field">
                  <label htmlFor="irreg-class" className="form-label">
                    Linked Class (optional)
                  </label>
                  <select
                    id="irreg-class"
                    className="select"
                    value={irregClassId}
                    onChange={(e) => {
                      const val = e.target.value;
                      setIrregClassId(val);
                      const cls = classes.find((c) => String(c.id) === val);
                      if (cls && !irregTitle.trim()) {
                        setIrregTitle(cls.name);
                        setIrregDuration(String(cls.duration));
                        setIrregLocation(cls.location);
                      }
                    }}
                  >
                    <option value="">None (ad-hoc)</option>
                    {classes.map((c) => (
                      <option key={c.id} value={String(c.id)}>
                        {c.name} ({c.duration}m)
                      </option>
                    ))}
                  </select>
                </div>

                <div className="form-field form-field-full">
                  <label htmlFor="irreg-title" className="form-label">
                    Title
                  </label>
                  <input
                    id="irreg-title"
                    type="text"
                    className="input"
                    placeholder="e.g. Makeup lesson / Private prep"
                    value={irregTitle}
                    onChange={(e) => setIrregTitle(e.target.value)}
                  />
                </div>

                <div className="form-field">
                  <label htmlFor="irreg-date" className="form-label">
                    Date *
                  </label>
                  <input
                    id="irreg-date"
                    type="date"
                    required
                    className="input tabular"
                    value={irregDate}
                    onChange={(e) => setIrregDate(e.target.value)}
                  />
                </div>

                <div className="form-field">
                  <label htmlFor="irreg-time" className="form-label">
                    Start Time ({calendar.timezoneAbbr}) *
                  </label>
                  <input
                    id="irreg-time"
                    type="time"
                    step={60}
                    required
                    className="input tabular"
                    value={irregStartTime}
                    onChange={(e) => setIrregStartTime(e.target.value)}
                  />
                </div>

                <div className="form-field">
                  <label htmlFor="irreg-dur" className="form-label">
                    Duration (min) *
                  </label>
                  <input
                    id="irreg-dur"
                    type="number"
                    min={15}
                    max={480}
                    required
                    className="input tabular"
                    value={irregDuration}
                    onChange={(e) => setIrregDuration(e.target.value)}
                  />
                </div>

                <div className="form-field">
                  <label htmlFor="irreg-loc" className="form-label">
                    Location *
                  </label>
                  <select
                    id="irreg-loc"
                    className="select"
                    value={irregLocation}
                    onChange={(e) =>
                      setIrregLocation(e.target.value as ClassLocation)
                    }
                  >
                    {CLASS_LOCATIONS.map((loc) => (
                      <option key={loc} value={loc}>
                        {loc}
                      </option>
                    ))}
                  </select>
                </div>

                {editingIrregularId === null && (
                  <div className="form-field">
                    <label htmlFor="irreg-weeks" className="form-label">
                      Repeat Weeks (1–12)
                    </label>
                    <input
                      id="irreg-weeks"
                      type="number"
                      min={1}
                      max={12}
                      required
                      className="input tabular"
                      value={irregRepeatWeeks}
                      onChange={(e) => setIrregRepeatWeeks(e.target.value)}
                    />
                  </div>
                )}

                <div
                  className={`form-field${
                    editingIrregularId !== null ? " form-field-full" : ""
                  }`}
                >
                  <label htmlFor="irreg-note" className="form-label">
                    Note
                  </label>
                  <input
                    id="irreg-note"
                    type="text"
                    className="input"
                    placeholder="Optional details"
                    value={irregNote}
                    onChange={(e) => setIrregNote(e.target.value)}
                  />
                </div>
              </div>

              {editingIrregularId === null && (
                <p className="form-hint">
                  Schedules:{" "}
                  {previewRepeatedDates(irregDate, Number(irregRepeatWeeks))}
                </p>
              )}

              <div className="form-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setIrregularOpen(false)}
                >
                  Cancel
                </button>
                {editingIrregularId !== null &&
                  editingIrregularSeriesCount > 1 && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={submitting}
                      onClick={(e) => handleSubmitIrregular(e, "series")}
                    >
                      Save All {editingIrregularSeriesCount} Weeks
                    </button>
                  )}
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={submitting}
                >
                  {submitting
                    ? "Saving…"
                    : editingIrregularId !== null
                      ? "Save Changes"
                      : "Schedule Class"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Availability Exception Modal */}
      {availExOpen && (
        <div
          className="modal-backdrop"
          onClick={() => setAvailExOpen(false)}
        >
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">Availability Exceptions</h2>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setAvailExOpen(false)}
              >
                Close
              </button>
            </div>
            <div className="modal-body section-stack">
              <form
                onSubmit={handleSubmitAvailException}
                className="section-stack"
              >
                <div className="form-grid-2">
                  <div className="form-field form-field-full">
                    <span className="form-label">Exception Type</span>
                    <div className="chips">
                      <button
                        type="button"
                        className={`btn btn-sm ${
                          availExKind === "available"
                            ? "btn-primary"
                            : "btn-secondary"
                        }`}
                        onClick={() => setAvailExKind("available")}
                      >
                        Open Extra Hours
                      </button>
                      <button
                        type="button"
                        className={`btn btn-sm ${
                          availExKind === "unavailable"
                            ? "btn-primary"
                            : "btn-secondary"
                        }`}
                        onClick={() => setAvailExKind("unavailable")}
                      >
                        Block Hours (Unavailable)
                      </button>
                    </div>
                    <span className="form-hint">
                      {availExKind === "available"
                        ? "Example: open Friday 7:00–9:00 PM for one or more specific weeks."
                        : "Example: block Tuesday 4:00–6:00 PM for a personal appointment."}
                    </span>
                  </div>

                  <div className="form-field">
                    <label htmlFor="avex-date" className="form-label">
                      Date *
                    </label>
                    <input
                      id="avex-date"
                      type="date"
                      required
                      className="input tabular"
                      value={availExDate}
                      onChange={(e) => setAvailExDate(e.target.value)}
                    />
                  </div>
                  <div className="form-field">
                    <label htmlFor="avex-weeks" className="form-label">
                      Repeat Weeks (1–12)
                    </label>
                    <input
                      id="avex-weeks"
                      type="number"
                      min={1}
                      max={12}
                      required
                      className="input tabular"
                      value={availExRepeatWeeks}
                      onChange={(e) => setAvailExRepeatWeeks(e.target.value)}
                    />
                  </div>

                  <div className="form-field">
                    <label htmlFor="avex-start" className="form-label">
                      Start Time ({calendar.timezoneAbbr}) *
                    </label>
                    <input
                      id="avex-start"
                      type="time"
                      step={60}
                      required
                      className="input tabular"
                      value={availExStart}
                      onChange={(e) => setAvailExStart(e.target.value)}
                    />
                  </div>
                  <div className="form-field">
                    <label htmlFor="avex-end" className="form-label">
                      End Time ({calendar.timezoneAbbr}) *
                    </label>
                    <input
                      id="avex-end"
                      type="time"
                      step={60}
                      required
                      className="input tabular"
                      value={availExEnd}
                      onChange={(e) => setAvailExEnd(e.target.value)}
                    />
                  </div>

                  <div className="form-field form-field-full">
                    <label htmlFor="avex-note" className="form-label">
                      Note
                    </label>
                    <input
                      id="avex-note"
                      type="text"
                      className="input"
                      placeholder="Optional reason"
                      value={availExNote}
                      onChange={(e) => setAvailExNote(e.target.value)}
                    />
                    <span className="form-hint">
                      Applies to:{" "}
                      {previewRepeatedDates(
                        availExDate,
                        Number(availExRepeatWeeks)
                      )}
                    </span>
                  </div>
                </div>
                <div className="form-actions">
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={submitting}
                  >
                    {submitting ? "Saving…" : "Add Exception"}
                  </button>
                </div>
              </form>

              <div className="cal-ex-list-wrap">
                <div className="week-unscheduled-label">
                  Active exceptions in {calendar.rangeLabel}
                </div>
                {weekExceptions.length === 0 ? (
                  <p className="sub-text">No availability exceptions this week.</p>
                ) : (
                  <div className="cal-ex-list">
                    {weekExceptions.map((ex) => (
                      <div key={ex.id} className="cal-ex-row">
                        <div>
                          <span
                            className={`badge ${
                              ex.kind === "available"
                                ? "badge-green"
                                : "badge-warn"
                            }`}
                          >
                            {ex.kind === "available" ? "Open" : "Blocked"}
                          </span>{" "}
                          <strong className="tabular">
                            {formatIsoDateWithWeekday(ex.date)} ·{" "}
                            {formatIntervalRange(ex.startTime, ex.endTime)}
                          </strong>
                          {ex.note && (
                            <span className="sub-text">{ex.note}</span>
                          )}
                        </div>
                        <div className="table-actions">
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            disabled={submitting}
                            onClick={() =>
                              handleDeleteAvailException(ex.id, "single")
                            }
                          >
                            Remove
                          </button>
                          {(ex.seriesCount ?? 1) > 1 && (
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              disabled={submitting}
                              onClick={() =>
                                handleDeleteAvailException(ex.id, "series")
                              }
                            >
                              All {ex.seriesCount}w
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Weekly Recurring Coaching Hours Modal */}
      {hoursModalOpen && (
        <div
          className="modal-backdrop"
          onClick={() => setHoursModalOpen(false)}
        >
          <div
            className="modal-panel"
            style={{ maxWidth: 640 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <h2 className="modal-title">Weekly Coaching Hours</h2>
                <div className="sub-text">
                  Default recurring availability (Pacific Time, Sun–Sat)
                </div>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setHoursModalOpen(false)}
              >
                Close
              </button>
            </div>
            <form
              className="modal-body section-stack"
              onSubmit={handleSaveWeeklyHours}
            >
              <div className="cal-hours-list">
                {WEEKDAYS.map((day) => {
                  const dayRules = rulesDraft
                    .map((r, idx) => ({ r, idx }))
                    .filter((item) => item.r.dayOfWeek === day.value);
                  return (
                    <div key={day.value} className="cal-hours-day-row">
                      <div className="cal-hours-day-head">
                        <strong>{day.label}</strong>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => addDraftRule(day.value)}
                        >
                          + Window
                        </button>
                      </div>
                      {dayRules.length === 0 ? (
                        <span className="sub-text">Unavailable all day</span>
                      ) : (
                        <div className="cal-hours-windows">
                          {dayRules.map(({ r, idx }) => (
                            <div key={idx} className="cal-hours-window-row">
                              <input
                                type="time"
                                step={60}
                                required
                                className="input tabular"
                                value={r.startTime}
                                onChange={(e) =>
                                  updateDraftRule(idx, {
                                    startTime: e.target.value,
                                  })
                                }
                              />
                              <span className="sub-text">to</span>
                              <input
                                type="time"
                                step={60}
                                required
                                className="input tabular"
                                value={
                                  r.endTime === "24:00" ? "23:59" : r.endTime
                                }
                                onChange={(e) =>
                                  updateDraftRule(idx, {
                                    endTime: e.target.value,
                                  })
                                }
                              />
                              <button
                                type="button"
                                className="btn btn-danger btn-sm"
                                onClick={() => removeDraftRule(idx)}
                              >
                                Remove
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="form-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setHoursModalOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={submitting}
                >
                  {submitting ? "Saving…" : "Save Weekly Hours"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add / Edit Class Modal */}
      {classModalOpen && (
        <div
          className="modal-backdrop"
          onClick={() => setClassModalOpen(false)}
        >
          <div
            className="modal-panel"
            style={{ maxWidth: 620 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h2 className="modal-title">
                {classForm.id === null ? "Add Class" : "Edit Class"}
              </h2>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setClassModalOpen(false)}
              >
                Close
              </button>
            </div>
            <form
              className="modal-body section-stack"
              onSubmit={handleSubmitClass}
            >
              {classModalError && (
                <div
                  className="banner banner-err"
                  role="alert"
                  style={{ marginBottom: 0 }}
                >
                  <span>{classModalError}</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setClassModalError(null)}
                  >
                    Dismiss
                  </button>
                </div>
              )}

              <div className="form-grid-2">
                <div className="form-field form-field-full">
                  <label htmlFor="c-name" className="form-label">
                    Class Name *
                  </label>
                  <input
                    id="c-name"
                    type="text"
                    className="input"
                    required
                    placeholder="e.g. Saturday Endgame Lab"
                    value={classForm.name}
                    onChange={(e) =>
                      setClassForm((prev) => ({
                        ...prev,
                        name: e.target.value,
                      }))
                    }
                  />
                </div>

                <div className="form-field">
                  <label htmlFor="c-type" className="form-label">
                    Type *
                  </label>
                  <input
                    id="c-type"
                    list="class-type-options"
                    className="input"
                    required
                    placeholder="general, endgame, middlegame…"
                    value={classForm.type}
                    onChange={(e) =>
                      setClassForm((prev) => ({
                        ...prev,
                        type: e.target.value,
                      }))
                    }
                  />
                  <datalist id="class-type-options">
                    {CLASS_TYPE_SUGGESTIONS.map((t) => (
                      <option key={t} value={t} />
                    ))}
                  </datalist>
                </div>

                <div className="form-field">
                  <label htmlFor="c-loc" className="form-label">
                    Location *
                  </label>
                  <select
                    id="c-loc"
                    className="select"
                    value={classForm.location}
                    onChange={(e) =>
                      setClassForm((prev) => ({
                        ...prev,
                        location: e.target.value as ClassLocation,
                      }))
                    }
                  >
                    {CLASS_LOCATIONS.map((loc) => (
                      <option key={loc} value={loc}>
                        {loc}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="form-field">
                  <label htmlFor="c-cap" className="form-label">
                    Capacity *
                  </label>
                  <input
                    id="c-cap"
                    type="number"
                    min={1}
                    max={500}
                    required
                    className="input tabular"
                    value={classForm.capacity}
                    onChange={(e) =>
                      setClassForm((prev) => ({
                        ...prev,
                        capacity: e.target.value,
                      }))
                    }
                  />
                </div>

                <div className="form-field">
                  <label htmlFor="c-dur" className="form-label">
                    Duration (min) *
                  </label>
                  <input
                    id="c-dur"
                    type="number"
                    min={15}
                    max={480}
                    required
                    className="input tabular"
                    value={classForm.duration}
                    onChange={(e) =>
                      setClassForm((prev) => ({
                        ...prev,
                        duration: e.target.value,
                      }))
                    }
                  />
                </div>

                <div className="form-field form-field-full">
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      flexWrap: "wrap",
                    }}
                  >
                    <span className="form-label">
                      Typical Weekly Schedule (Pacific Time)
                    </span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={addClassScheduleSlot}
                    >
                      + Add Time Slot
                    </button>
                  </div>
                  {classForm.schedules.length === 0 ? (
                    <p className="form-hint">
                      Optional &amp; subject to change — leave blank for Flexible
                      / Unscheduled classes. Updating a class&apos;s usual slot
                      never alters past sessions.
                    </p>
                  ) : (
                    <>
                      <div className="schedule-slot-list">
                        {classForm.schedules.map((slot, index) => (
                          <div key={index} className="schedule-slot-row">
                            <label
                              htmlFor={`c-slot-day-${index}`}
                              className="sr-only"
                            >
                              Weekday for slot {index + 1}
                            </label>
                            <select
                              id={`c-slot-day-${index}`}
                              className="select"
                              value={slot.dayOfWeek}
                              onChange={(e) =>
                                updateClassScheduleSlot(index, {
                                  dayOfWeek: Number(e.target.value),
                                })
                              }
                            >
                              {WEEKDAYS.map((day) => (
                                <option key={day.value} value={day.value}>
                                  {day.label}
                                </option>
                              ))}
                            </select>
                            <label
                              htmlFor={`c-slot-time-${index}`}
                              className="sr-only"
                            >
                              Start time for slot {index + 1}
                            </label>
                            <input
                              id={`c-slot-time-${index}`}
                              type="time"
                              step={60}
                              required
                              className="input tabular"
                              value={slot.startTime}
                              onChange={(e) =>
                                updateClassScheduleSlot(index, {
                                  startTime: e.target.value,
                                })
                              }
                            />
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              onClick={() => removeClassScheduleSlot(index)}
                            >
                              Remove
                            </button>
                          </div>
                        ))}
                      </div>
                      <p className="form-hint">
                        Subject to change — used for the recurring weekly
                        calendar; past sessions stay unchanged.
                      </p>
                    </>
                  )}
                </div>
              </div>

              <div className="form-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setClassModalOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={!dbReady || submitting}
                >
                  {submitting
                    ? "Saving…"
                    : classForm.id === null
                      ? "Create Class"
                      : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
