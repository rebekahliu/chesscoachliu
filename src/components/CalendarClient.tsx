"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import DbBanner from "@/components/DbBanner";
import { getEffectiveSessionRate, getTieredSessionRate } from "@/lib/billing";
import {
  formatCurrency,
  formatDurationShort,
  formatScheduleSlot,
  formatTime12h,
  minutesToHHMM,
  timeToMinutes,
} from "@/lib/format";
import {
  addDaysToIsoDate,
  formatIsoDateShort,
  formatIsoDateWithWeekday,
  getCurrentPacificTime,
  getDayOfWeekFromIsoDate,
  getPacificWeekStart,
  isoToPacificDateTimeInput,
  pacificDateTimeToIso,
  pacificLocalInputToIso,
} from "@/lib/pacific-time";
import {
  ALLOWED_DURATIONS,
  CLASS_LOCATIONS,
  CLASS_TYPE_SUGGESTIONS,
  WEEKDAYS,
  snapToAllowedDuration,
  type AllowedDuration,
  type AvailabilityOverrideDto,
  type AvailabilityOverrideKind,
  type AvailabilityRuleDto,
  type CalendarEventDto,
  type CalendarRosterUndoPayload,
  type CalendarScheduledStudentDto,
  type CalendarStudentOption,
  type ClassDto,
  type ClassLocation,
  type DatabaseStatus,
  type TimeIntervalDto,
  type WeekCalendarDto,
} from "@/lib/types";

interface Props {
  dbStatus: DatabaseStatus;
  initialCalendar: WeekCalendarDto;
  classes: ClassDto[];
  students: CalendarStudentOption[];
  initialAvailabilityRules: AvailabilityRuleDto[];
}

interface PositionedCalendarEvent extends CalendarEventDto {
  colIndex: number;
  colCount: number;
}

interface EventResizeState {
  ev: CalendarEventDto;
  startY: number;
  initialDuration: number;
  previewDuration: AllowedDuration;
}

interface EventDragState {
  ev: CalendarEventDto;
  pointerId: number;
  startX: number;
  startY: number;
  grabOffsetY: number;
  activated: boolean;
  previewDate: string;
  previewStartMin: number;
  previewStartTime: string;
}

interface SavingMoveState {
  key: string;
  date: string;
  startMin: number;
  startTime: string;
}

interface ToastState {
  id: number;
  message: string;
  undoLabel?: string;
  onUndo?: () => Promise<void> | void;
  durationMs: number;
}

interface CancelDayUndoPayload {
  createdCancelIds: number[];
  replacedReschedules: Record<string, unknown>[];
  deletedIrregulars: Record<string, unknown>[];
  createdAvailabilityOverrideId: number | null;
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
const DRAG_SNAP_MINUTES = 15;
const DRAG_THRESHOLD_PX = 5;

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

function formatStartWithDuration(
  startTime: string,
  durationMinutes: number
): string {
  return `${formatTime12h(startTime)} · ${formatDurationShort(durationMinutes)}`;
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

type CalendarEventVisualState =
  | "future-available"
  | "future-full"
  | "past-logged"
  | "past-unlogged";

function getEventVisualState(
  ev: CalendarEventDto,
  nowDate: string,
  nowMin: number
): CalendarEventVisualState {
  if (ev.loggedSession !== null) return "past-logged";
  const isPast =
    ev.date < nowDate || (ev.date === nowDate && ev.endMin <= nowMin);
  if (isPast) return "past-unlogged";
  const isFull =
    ev.capacity !== null && ev.enrolledCount !== null
      ? ev.enrolledCount >= ev.capacity
      : true;
  return isFull ? "future-full" : "future-available";
}

function getEventStateClass(state: CalendarEventVisualState): string {
  switch (state) {
    case "future-available":
      return "week-event-future-available";
    case "future-full":
      return "week-event-future-full";
    case "past-logged":
      return "week-event-past-logged";
    case "past-unlogged":
      return "week-event-past-unlogged";
  }
}

export default function CalendarClient({
  dbStatus,
  initialCalendar,
  classes: initialClasses,
  students: initialStudents,
  initialAvailabilityRules,
}: Props) {
  const dbReady = dbStatus.status === "connected";

  const [loadedData, setLoadedData] = useState<{
    baseCalendar: WeekCalendarDto;
    calendar: WeekCalendarDto;
    classes: ClassDto[];
    students: CalendarStudentOption[];
    availabilityRules: AvailabilityRuleDto[];
  } | null>(null);

  const activeLoaded =
    loadedData && loadedData.baseCalendar === initialCalendar
      ? loadedData
      : null;
  const calendar = activeLoaded?.calendar ?? initialCalendar;
  const classes = activeLoaded?.classes ?? initialClasses;
  const students = activeLoaded?.students ?? initialStudents;
  const availabilityRules =
    activeLoaded?.availabilityRules ?? initialAvailabilityRules;

  const [loadingWeek, setLoadingWeek] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const loadWeekSeqRef = useRef(0);

  const [showAvailable, setShowAvailable] = useState(true);
  const [typeFilter, setTypeFilter] = useState("all");

  const [nowPacific, setNowPacific] = useState<{
    date: string;
    minutesFromMidnight: number;
    hhmm: string;
  }>(() => ({
    date: initialCalendar.todayDate,
    minutesFromMidnight: initialCalendar.nowMinutesFromMidnight,
    hhmm: minutesToHHMM(initialCalendar.nowMinutesFromMidnight),
  }));

  useEffect(() => {
    const id = window.setInterval(() => {
      setNowPacific(getCurrentPacificTime());
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);

  // Modal state
  const [selectedEventState, setSelectedEvent] =
    useState<CalendarEventDto | null>(null);
  const selectedEvent = useMemo(() => {
    if (!selectedEventState) return null;
    for (const day of calendar.days) {
      const updated = day.events.find(
        (ev) => ev.key === selectedEventState.key
      );
      if (updated) return updated;
    }
    return null;
  }, [calendar.days, selectedEventState]);
  const [eventMode, setEventMode] = useState<"details" | "move" | "cancel">(
    "details"
  );
  const [moveDate, setMoveDate] = useState("");
  const [moveTime, setMoveTime] = useState("16:00");
  const [moveDuration, setMoveDuration] = useState("60");
  const [moveRepeatWeeks, setMoveRepeatWeeks] = useState("1");
  const [moveNote, setMoveNote] = useState("");

  // Inline single-date roster management state (Event Detail Modal)
  const [rosterBusy, setRosterBusy] = useState(false);
  const [rosterError, setRosterError] = useState<string | null>(null);
  const [rosterAddStudentId, setRosterAddStudentId] = useState("");
  const [rosterAddQuery, setRosterAddQuery] = useState("");
  const [rosterAddOpen, setRosterAddOpen] = useState(false);
  const [rosterAddHighlightIdx, setRosterAddHighlightIdx] = useState(0);
  const rosterAddComboRef = useRef<HTMLDivElement | null>(null);
  const rosterAddInputRef = useRef<HTMLInputElement | null>(null);
  const [switchingStudent, setSwitchingStudent] =
    useState<CalendarScheduledStudentDto | null>(null);
  const [switchTargetMode, setSwitchTargetMode] = useState<"week" | "custom">(
    "week"
  );
  const [switchTargetEventKey, setSwitchTargetEventKey] = useState("");
  const [switchCustomClassId, setSwitchCustomClassId] = useState("");
  const [switchCustomDate, setSwitchCustomDate] = useState("");

  // Quick slot action state (when clicking an open slot block)
  const [slotAction, setSlotAction] = useState<{
    date: string;
    slot: TimeIntervalDto;
    clickedStartTime: string;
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

  // Cancel all classes in a day modal state
  const [cancelDayOpen, setCancelDayOpen] = useState(false);
  const [cancelDayDate, setCancelDayDate] = useState(initialCalendar.todayDate);
  const [cancelDayNote, setCancelDayNote] = useState("");
  const [cancelDayBlockAvail, setCancelDayBlockAvail] = useState(false);

  // Weekly recurring availability rules modal state
  const [hoursModalOpen, setHoursModalOpen] = useState(false);
  const [rulesDraft, setRulesDraft] = useState<RuleDraft[]>([]);

  // Class create/edit/delete state
  const [classModalOpen, setClassModalOpen] = useState(false);
  const [classForm, setClassForm] = useState<ClassFormState>(EMPTY_CLASS_FORM);
  const [classModalError, setClassModalError] = useState<string | null>(null);
  const [deletingClassId, setDeletingClassId] = useState<number | null>(null);

  // Inline log / edit session modal state
  const [logModalEvent, setLogModalEvent] = useState<CalendarEventDto | null>(
    null
  );
  const [logDateTime, setLogDateTime] = useState("");
  const [logDuration, setLogDuration] = useState<AllowedDuration>(60);
  const [logStudentIds, setLogStudentIds] = useState<number[]>([]);
  const [logPriceOverride, setLogPriceOverride] = useState("");
  const [logModalError, setLogModalError] = useState<string | null>(null);
  const [deletingLogSession, setDeletingLogSession] = useState(false);

  const [submitting, setSubmitting] = useState(false);

  // Bottom-edge drag-to-resize state (snaps strictly to 30 or 60 min)
  const [resizeState, setResizeState] = useState<EventResizeState | null>(null);
  const [savingResize, setSavingResize] = useState<{
    key: string;
    duration: AllowedDuration;
  } | null>(null);
  const resizeStateRef = useRef<EventResizeState | null>(null);

  // Drag-and-drop single-session rescheduling state (15-min snap)
  const [dragState, setDragState] = useState<EventDragState | null>(null);
  const [savingMove, setSavingMove] = useState<SavingMoveState | null>(null);
  const dragStateRef = useRef<EventDragState | null>(null);
  const dayColRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const calendarDaysRef = useRef(calendar.days);
  const initialCalendarRef = useRef(initialCalendar);
  const prevEffectInitialCalendarRef = useRef(initialCalendar);
  const calendarWeekStartRef = useRef(calendar.weekStart);
  const wasHiddenRef = useRef(false);
  const submittingRef = useRef(submitting);
  const gridHoursRef = useRef({
    minHour: DEFAULT_MIN_HOUR,
    maxHour: DEFAULT_MAX_HOUR,
  });

  const suppressEventClickRef = useRef(false);

  useEffect(() => {
    calendarDaysRef.current = calendar.days;
  }, [calendar.days]);

  useEffect(() => {
    initialCalendarRef.current = initialCalendar;
  }, [initialCalendar]);

  useEffect(() => {
    calendarWeekStartRef.current = calendar.weekStart;
  }, [calendar.weekStart]);

  useEffect(() => {
    submittingRef.current = submitting;
  }, [submitting]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const showToast = useCallback(
    (
      message: string,
      options?: {
        undoLabel?: string;
        onUndo?: () => Promise<void> | void;
        durationMs?: number;
      }
    ) => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      const id = Date.now() + Math.random();
      const durationMs =
        options?.durationMs ?? (options?.onUndo ? 10_000 : 2800);
      setToast({
        id,
        message,
        undoLabel: options?.undoLabel,
        onUndo: options?.onUndo,
        durationMs,
      });
    },
    []
  );

  // Auto-dismiss toast only once background week refreshes finish so Undo
  // never expires while the calendar is still reloading.
  useEffect(() => {
    if (!toast || loadingWeek) {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      return;
    }
    const toastId = toast.id;
    toastTimerRef.current = window.setTimeout(() => {
      setToast((prev) => (prev?.id === toastId ? null : prev));
      toastTimerRef.current = null;
    }, toast.durationMs);
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, [toast, loadingWeek]);

  const loadWeek = useCallback(
    async (
      targetDateOrWeek: string,
      updateUrl = true,
      options?: { silent?: boolean }
    ) => {
      const silent = options?.silent === true;
      const normalized = getPacificWeekStart(targetDateOrWeek);
      const seq = ++loadWeekSeqRef.current;
      const baseCalendar = initialCalendarRef.current;
      if (!silent) {
        setLoadingWeek(true);
        setError(null);
      }
      try {
        const res = await fetch(`/api/calendar?week=${normalized}`, {
          cache: "no-store",
        });
        const data = await res.json().catch(() => ({}));
        if (seq !== loadWeekSeqRef.current) return;
        if (!res.ok) {
          if (!silent) {
            setError(data.error ?? "Failed to load calendar week.");
          }
          return;
        }
        setLoadedData({
          baseCalendar,
          calendar: data.calendar,
          classes: data.classes,
          students: data.students,
          availabilityRules: data.availabilityRules,
        });
        if (updateUrl && typeof window !== "undefined") {
          const url = new URL(window.location.href);
          url.searchParams.set("week", normalized);
          window.history.replaceState({}, "", url.toString());
        }
      } catch {
        if (seq !== loadWeekSeqRef.current) return;
        if (!silent) {
          setError("Network error while loading calendar.");
        }
      } finally {
        if (seq === loadWeekSeqRef.current) {
          setLoadingWeek(false);
        }
      }
    },
    []
  );

  const refreshCurrentWeek = useCallback(async () => {
    await loadWeek(calendar.weekStart, false);
  }, [calendar.weekStart, loadWeek]);

  // Close transient event modals when Next.js <Activity> hides this route
  useLayoutEffect(() => {
    return () => {
      setSelectedEvent(null);
      setSlotAction(null);
      setLogModalEvent(null);
      setCancelDayOpen(false);
      setRosterError(null);
      setRosterAddStudentId("");
      setRosterAddQuery("");
      setRosterAddOpen(false);
      setRosterAddHighlightIdx(0);
      setSwitchingStudent(null);
      setSwitchTargetMode("week");
      setSwitchTargetEventKey("");
      setSwitchCustomClassId("");
      setSwitchCustomDate("");
    };
  }, []);

  // Refresh the displayed week when <Activity> becomes visible again without new server props
  // (e.g., browser Back/Forward after editing student enrollments).
  useEffect(() => {
    const propsChanged =
      prevEffectInitialCalendarRef.current !== initialCalendar;
    prevEffectInitialCalendarRef.current = initialCalendar;

    if (wasHiddenRef.current) {
      wasHiddenRef.current = false;
      if (!propsChanged && dbReady) {
        void loadWeek(calendarWeekStartRef.current, false, { silent: true });
      }
    }

    return () => {
      wasHiddenRef.current = true;
    };
  }, [initialCalendar, dbReady, loadWeek]);

  // Also refresh silently when returning to this browser tab (e.g., edits made in another tab).
  useEffect(() => {
    if (!dbReady) return;
    function handleVisibilityChange() {
      if (document.visibilityState !== "visible") return;
      if (
        submittingRef.current ||
        dragStateRef.current !== null ||
        resizeStateRef.current !== null
      ) {
        return;
      }
      void loadWeek(calendarWeekStartRef.current, false, { silent: true });
    }
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () =>
      document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [dbReady, loadWeek]);

  // Date-resolved scheduled students for a calendar event
  const getScheduledStudents = useCallback(
    (ev: CalendarEventDto) => ev.scheduledStudents,
    []
  );

  // Compute grid hours and positioned events
  const {
    minHour,
    maxHour,
    positionedByDate,
    totalEvents,
    loggedCount,
    unloggedPastCount,
    totalAvailableMinutes,
    weekExceptions,
  } = useMemo(() => {
    let earliest = DEFAULT_MIN_HOUR * 60;
    let latest = DEFAULT_MAX_HOUR * 60;
    let eventCount = 0;
    let logged = 0;
    let unloggedPast = 0;
    let availMins = 0;
    const exceptions: AvailabilityOverrideDto[] = [];
    const byDate = new Map<string, PositionedCalendarEvent[]>();

    let savingMovedEvent: CalendarEventDto | null = null;
    if (savingMove) {
      for (const day of calendar.days) {
        const found = day.events.find((ev) => ev.key === savingMove.key);
        if (found) {
          savingMovedEvent = {
            ...found,
            date: savingMove.date,
            startTime: savingMove.startTime,
            startMin: savingMove.startMin,
            endMin: Math.min(1440, savingMove.startMin + found.duration),
          };
          break;
        }
      }
    }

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

      const dayEventsProjected = savingMove
        ? [
            ...day.events.filter((ev) => ev.key !== savingMove.key),
            ...(savingMovedEvent && savingMove.date === day.date
              ? [savingMovedEvent]
              : []),
          ]
        : day.events;

      const filteredEvents = dayEventsProjected.filter((ev) => {
        if (typeFilter === "all") return true;
        if (typeFilter === "irregular") return ev.source === "irregular";
        return ev.classType?.toLowerCase() === typeFilter;
      });

      for (const ev of dayEventsProjected) {
        earliest = Math.min(earliest, ev.startMin);
        latest = Math.max(latest, ev.endMin);
      }

      for (const ev of filteredEvents) {
        const state = getEventVisualState(
          ev,
          nowPacific.date,
          nowPacific.minutesFromMidnight
        );
        if (state === "past-logged") logged += 1;
        else if (state === "past-unlogged") unloggedPast += 1;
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
      loggedCount: logged,
      unloggedPastCount: unloggedPast,
      totalAvailableMinutes: availMins,
      weekExceptions: exceptions,
    };
  }, [
    calendar.days,
    typeFilter,
    nowPacific.date,
    nowPacific.minutesFromMidnight,
    savingMove,
  ]);

  useEffect(() => {
    gridHoursRef.current = { minHour, maxHour };
  }, [minHour, maxHour]);

  const hours = useMemo(() => {
    const list: number[] = [];
    for (let h = minHour; h < maxHour; h++) {
      list.push(h);
    }
    return list;
  }, [minHour, maxHour]);

  const gridHeight = hours.length * HOUR_HEIGHT;

  const isNowInWeek = calendar.days.some((d) => d.date === nowPacific.date);
  const isNowInTimeRange =
    nowPacific.minutesFromMidnight >= minHour * 60 &&
    nowPacific.minutesFromMidnight <= maxHour * 60;
  const nowTopPx =
    ((nowPacific.minutesFromMidnight - minHour * 60) / 60) * HOUR_HEIGHT;

  // Inline single-date roster helpers & candidates
  const resetRosterUiState = useCallback(() => {
    setRosterError(null);
    setRosterAddStudentId("");
    setRosterAddQuery("");
    setRosterAddOpen(false);
    setRosterAddHighlightIdx(0);
    setSwitchingStudent(null);
    setSwitchTargetMode("week");
    setSwitchTargetEventKey("");
    setSwitchCustomClassId("");
    setSwitchCustomDate("");
  }, []);

  useEffect(() => {
    if (!rosterAddOpen) return;
    function handleOutsideMouseDown(e: MouseEvent) {
      if (
        rosterAddComboRef.current &&
        !rosterAddComboRef.current.contains(e.target as Node)
      ) {
        setRosterAddOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutsideMouseDown);
    return () =>
      document.removeEventListener("mousedown", handleOutsideMouseDown);
  }, [rosterAddOpen]);

  const closeEventModal = useCallback(() => {
    setSelectedEvent(null);
    resetRosterUiState();
  }, [resetRosterUiState]);

  const findSuggestedDateForClass = useCallback(
    (classId: number, anchorDate: string): string => {
      const cls = classes.find((c) => c.id === classId);
      if (!cls || cls.schedules.length === 0) return anchorDate;
      const dows = new Set(cls.schedules.map((s) => s.dayOfWeek));
      for (let offset = 0; offset < 7; offset++) {
        const candidate = addDaysToIsoDate(anchorDate, offset);
        if (dows.has(getDayOfWeekFromIsoDate(candidate))) {
          return candidate;
        }
      }
      return anchorDate;
    },
    [classes]
  );

  const rosterAddOptions = useMemo(() => {
    if (
      !selectedEvent ||
      selectedEvent.loggedSession !== null ||
      selectedEvent.classId === null
    ) {
      return {
        awayCandidates: [] as CalendarStudentOption[],
        otherActiveCandidates: [] as CalendarStudentOption[],
      };
    }
    const scheduledIds = new Set(
      selectedEvent.scheduledStudents.map((s) => s.id)
    );
    const awayIds = new Set(selectedEvent.awayStudents.map((s) => s.id));
    const awayCandidates: CalendarStudentOption[] = [];
    const otherActiveCandidates: CalendarStudentOption[] = [];
    for (const st of students) {
      if (!st.isActive || scheduledIds.has(st.id)) continue;
      if (awayIds.has(st.id)) {
        awayCandidates.push(st);
      } else {
        otherActiveCandidates.push(st);
      }
    }
    awayCandidates.sort((a, b) => a.name.localeCompare(b.name));
    otherActiveCandidates.sort((a, b) => a.name.localeCompare(b.name));
    return { awayCandidates, otherActiveCandidates };
  }, [selectedEvent, students]);

  const filteredRosterAddItems = useMemo(() => {
    const q = rosterAddQuery.trim().toLowerCase();
    const filterAndSort = (
      list: CalendarStudentOption[],
      isAway: boolean
    ) => {
      const matched = q
        ? list.filter((st) => st.name.toLowerCase().includes(q))
        : list;
      const sorted = q
        ? [...matched].sort((a, b) => {
            const aPrefix = a.name.toLowerCase().startsWith(q) ? 0 : 1;
            const bPrefix = b.name.toLowerCase().startsWith(q) ? 0 : 1;
            if (aPrefix !== bPrefix) return aPrefix - bPrefix;
            return a.name.localeCompare(b.name);
          })
        : matched;
      return sorted.map((student) => ({ student, isAway }));
    };
    return [
      ...filterAndSort(rosterAddOptions.awayCandidates, true),
      ...filterAndSort(rosterAddOptions.otherActiveCandidates, false),
    ];
  }, [rosterAddOptions, rosterAddQuery]);

  const resolvedAddStudent = useMemo(() => {
    const allCandidates = [
      ...rosterAddOptions.awayCandidates,
      ...rosterAddOptions.otherActiveCandidates,
    ];
    if (rosterAddStudentId) {
      const sid = Number(rosterAddStudentId);
      const exactById = allCandidates.find((s) => s.id === sid);
      if (exactById) return exactById;
    }
    const q = rosterAddQuery.trim().toLowerCase();
    if (!q) return null;
    const exactMatches = allCandidates.filter(
      (s) => s.name.toLowerCase() === q
    );
    return exactMatches.length === 1 ? exactMatches[0] : null;
  }, [rosterAddOptions, rosterAddStudentId, rosterAddQuery]);

  function handleSelectRosterAddStudent(student: CalendarStudentOption) {
    setRosterAddStudentId(String(student.id));
    setRosterAddQuery(student.name);
    setRosterAddOpen(false);
    setRosterAddHighlightIdx(0);
  }

  function handleClearRosterAddSearch(e: React.MouseEvent<HTMLButtonElement>) {
    e.preventDefault();
    setRosterAddQuery("");
    setRosterAddStudentId("");
    setRosterAddOpen(true);
    setRosterAddHighlightIdx(0);
    rosterAddInputRef.current?.focus();
  }

  function handleToggleRosterAddMenu(e: React.MouseEvent<HTMLButtonElement>) {
    e.preventDefault();
    setRosterAddOpen((prev) => !prev);
    rosterAddInputRef.current?.focus();
  }

  const selectedScheduledStudents = selectedEvent
    ? getScheduledStudents(selectedEvent)
    : [];
  const canEditSelectedRoster =
    dbReady && selectedEvent !== null && selectedEvent.classId !== null;
  const selectedEventDateLabel = selectedEvent
    ? formatIsoDateShort(selectedEvent.date)
    : "";
  const isSelectedEventAtCapacity =
    selectedEvent !== null &&
    selectedEvent.capacity !== null &&
    selectedScheduledStudents.length >= selectedEvent.capacity;
  const totalRosterAddCandidates =
    rosterAddOptions.awayCandidates.length +
    rosterAddOptions.otherActiveCandidates.length;
  const filteredRosterAddAway = filteredRosterAddItems.filter(
    (item) => item.isAway
  );
  const filteredRosterAddOther = filteredRosterAddItems.filter(
    (item) => !item.isAway
  );
  const clampedRosterAddHighlightIdx =
    filteredRosterAddItems.length > 0
      ? Math.min(rosterAddHighlightIdx, filteredRosterAddItems.length - 1)
      : 0;
  const activeRosterAddOptionId =
    rosterAddOpen && filteredRosterAddItems[clampedRosterAddHighlightIdx]
      ? `cal-roster-opt-${filteredRosterAddItems[clampedRosterAddHighlightIdx].student.id}`
      : undefined;

  const getWeekSwitchTargets = useCallback(
    (sourceEvent: CalendarEventDto, studentId: number): CalendarEventDto[] => {
      const list: CalendarEventDto[] = [];
      for (const day of calendar.days) {
        for (const ev of day.events) {
          if (ev.loggedSession !== null || ev.classId === null) continue;
          if (
            ev.classId === sourceEvent.classId &&
            ev.date === sourceEvent.date
          ) {
            continue;
          }
          if (ev.scheduledStudents.some((s) => s.id === studentId)) continue;
          list.push(ev);
        }
      }
      list.sort((a, b) =>
        a.date !== b.date
          ? a.date.localeCompare(b.date)
          : a.startMin - b.startMin
      );
      return list;
    },
    [calendar.days]
  );

  const weekSwitchTargets = useMemo(() => {
    if (!selectedEvent || !switchingStudent) return [];
    return getWeekSwitchTargets(selectedEvent, switchingStudent.id);
  }, [selectedEvent, switchingStudent, getWeekSwitchTargets]);

  function openSwitchStudentPanel(st: CalendarScheduledStudentDto) {
    if (!selectedEvent) return;
    setRosterError(null);
    if (switchingStudent?.id === st.id) {
      setSwitchingStudent(null);
      return;
    }
    const targets = getWeekSwitchTargets(selectedEvent, st.id);
    const defaultCustomClass =
      classes.find((c) => c.id !== selectedEvent.classId) ?? classes[0] ?? null;
    const defaultCustomDate = defaultCustomClass
      ? findSuggestedDateForClass(defaultCustomClass.id, selectedEvent.date)
      : selectedEvent.date;

    setSwitchingStudent(st);
    if (targets.length > 0) {
      setSwitchTargetMode("week");
      setSwitchTargetEventKey(targets[0].key);
    } else {
      setSwitchTargetMode("custom");
      setSwitchTargetEventKey("");
    }
    setSwitchCustomClassId(
      defaultCustomClass ? String(defaultCustomClass.id) : ""
    );
    setSwitchCustomDate(defaultCustomDate);
  }

  async function handleUndoCalendarRoster(
    undo: CalendarRosterUndoPayload,
    successMsg: string
  ) {
    setRosterBusy(true);
    setRosterError(null);
    try {
      const res = await fetch("/api/enrollment-overrides/calendar-action", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(undo),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error ?? "Failed to undo class roster change.";
        setRosterError(msg);
        setError(msg);
        return;
      }
      showToast(successMsg);
      await refreshCurrentWeek();
    } catch {
      const msg = "Network error while undoing class roster change.";
      setRosterError(msg);
      setError(msg);
    } finally {
      setRosterBusy(false);
    }
  }

  async function handleCalendarRosterRemove(
    ev: CalendarEventDto,
    st: CalendarScheduledStudentDto
  ) {
    if (!dbReady || rosterBusy || ev.classId === null) return;
    setRosterBusy(true);
    setRosterError(null);
    try {
      const res = await fetch("/api/enrollment-overrides/calendar-action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "remove",
          studentId: st.id,
          classId: ev.classId,
          date: ev.date,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRosterError(data.error ?? "Failed to remove student for this date.");
        return;
      }
      if (switchingStudent?.id === st.id) {
        setSwitchingStudent(null);
      }
      const undo = data.undo as CalendarRosterUndoPayload | undefined;
      const dateLabel = formatIsoDateShort(ev.date);
      const toastMsg =
        st.enrollmentSource === "temp_switch" && st.replacedClassName
          ? `Removed ${st.name} from ${ev.title} (returned to ${st.replacedClassName})`
          : `Removed ${st.name} from ${ev.title} (${dateLabel})`;
      showToast(
        toastMsg,
        undo
          ? {
              undoLabel: "Undo",
              onUndo: () =>
                handleUndoCalendarRoster(
                  undo,
                  `Restored ${st.name} to ${ev.title} (${dateLabel})`
                ),
            }
          : undefined
      );
      await refreshCurrentWeek();
    } catch {
      setRosterError("Network error while updating class roster.");
    } finally {
      setRosterBusy(false);
    }
  }

  async function handleCalendarRosterAdd(
    ev: CalendarEventDto,
    studentId: number,
    studentName: string
  ) {
    if (!dbReady || rosterBusy || ev.classId === null) return;
    setRosterBusy(true);
    setRosterError(null);
    try {
      const res = await fetch("/api/enrollment-overrides/calendar-action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "add",
          studentId,
          classId: ev.classId,
          date: ev.date,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRosterError(data.error ?? "Failed to add student for this date.");
        return;
      }
      setRosterAddStudentId("");
      setRosterAddQuery("");
      setRosterAddOpen(false);
      setRosterAddHighlightIdx(0);
      const undo = data.undo as CalendarRosterUndoPayload | undefined;
      const dateLabel = formatIsoDateShort(ev.date);
      const restored = data.summary === "restored";
      const toastMsg = restored
        ? `Restored ${studentName} to ${ev.title} (${dateLabel})`
        : `Added ${studentName} to ${ev.title} (${dateLabel})`;
      showToast(
        toastMsg,
        undo
          ? {
              undoLabel: "Undo",
              onUndo: () =>
                handleUndoCalendarRoster(
                  undo,
                  `Undid ${restored ? "restore" : "add"} of ${studentName}`
                ),
            }
          : undefined
      );
      await refreshCurrentWeek();
    } catch {
      setRosterError("Network error while updating class roster.");
    } finally {
      setRosterBusy(false);
    }
  }

  async function handleCalendarRosterSwitch(e: React.FormEvent) {
    e.preventDefault();
    if (
      !dbReady ||
      rosterBusy ||
      !selectedEvent ||
      !switchingStudent ||
      selectedEvent.classId === null
    ) {
      return;
    }

    let toClassId: number | null = null;
    let toDate = "";
    let toLabel = "";

    if (switchTargetMode === "week") {
      const targetEv = weekSwitchTargets.find(
        (ev) => ev.key === switchTargetEventKey
      );
      if (!targetEv || targetEv.classId === null) {
        setRosterError("Select a target class to switch to.");
        return;
      }
      toClassId = targetEv.classId;
      toDate = targetEv.date;
      toLabel =
        targetEv.date === selectedEvent.date
          ? targetEv.title
          : `${targetEv.title} (${formatIsoDateShort(targetEv.date)})`;
    } else {
      const parsedClassId = Number(switchCustomClassId);
      if (!Number.isInteger(parsedClassId) || parsedClassId <= 0) {
        setRosterError("Select a target class.");
        return;
      }
      if (!switchCustomDate) {
        setRosterError("Select a target date.");
        return;
      }
      const targetCls = classes.find((c) => c.id === parsedClassId);
      toClassId = parsedClassId;
      toDate = switchCustomDate;
      const clsName = targetCls?.name ?? "class";
      toLabel =
        toDate === selectedEvent.date
          ? clsName
          : `${clsName} (${formatIsoDateShort(toDate)})`;
    }

    if (
      toClassId === selectedEvent.classId &&
      toDate === selectedEvent.date
    ) {
      setRosterError(
        "Target class and date must be different from the current class."
      );
      return;
    }

    setRosterBusy(true);
    setRosterError(null);
    const studentName = switchingStudent.name;
    const fromTitle = selectedEvent.title;
    try {
      const res = await fetch("/api/enrollment-overrides/calendar-action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "switch",
          studentId: switchingStudent.id,
          fromClassId: selectedEvent.classId,
          fromDate: selectedEvent.date,
          toClassId,
          toDate,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRosterError(data.error ?? "Failed to switch student.");
        return;
      }
      setSwitchingStudent(null);
      const undo = data.undo as CalendarRosterUndoPayload | undefined;
      showToast(
        `Switched ${studentName} to ${toLabel}`,
        undo
          ? {
              undoLabel: "Undo",
              onUndo: () =>
                handleUndoCalendarRoster(
                  undo,
                  `Reverted ${studentName} back to ${fromTitle}`
                ),
            }
          : undefined
      );
      await refreshCurrentWeek();
    } catch {
      setRosterError("Network error while switching student.");
    } finally {
      setRosterBusy(false);
    }
  }

  // Handlers: open modals
  function openEventModal(ev: CalendarEventDto) {
    setError(null);
    resetRosterUiState();
    setLogModalEvent(null);
    setSelectedEvent(ev);
    setEventMode("details");
    setMoveDate(ev.date);
    setMoveTime(ev.startTime);
    setMoveDuration(String(snapToAllowedDuration(ev.duration)));
    setMoveRepeatWeeks("1");
    setMoveNote(ev.note ?? "");
  }

  function openLogSessionModal(ev: CalendarEventDto) {
    setError(null);
    setLogModalError(null);
    setSlotAction(null);
    setSelectedEvent(null);
    setLogModalEvent(ev);
    if (ev.loggedSession) {
      setLogDateTime(isoToPacificDateTimeInput(ev.loggedSession.datetime));
      setLogDuration(
        snapToAllowedDuration(ev.loggedSession.effectiveDuration ?? ev.duration)
      );
      setLogStudentIds([...ev.loggedSession.studentIds]);
      setLogPriceOverride(
        ev.loggedSession.pricePerStudentOverride !== null
          ? ev.loggedSession.pricePerStudentOverride.toFixed(2)
          : ""
      );
    } else {
      setLogDateTime(`${ev.date}T${ev.startTime}`);
      setLogDuration(snapToAllowedDuration(ev.duration));
      if (ev.scheduledStudents.length > 0) {
        setLogStudentIds(ev.scheduledStudents.map((s) => s.id));
      } else if (ev.studentId !== null) {
        setLogStudentIds([ev.studentId]);
      } else {
        setLogStudentIds([]);
      }
      setLogPriceOverride("");
    }
  }

  function toggleLogStudent(studentId: number) {
    setLogStudentIds((prev) =>
      prev.includes(studentId)
        ? prev.filter((id) => id !== studentId)
        : [...prev, studentId]
    );
  }

  function selectEnrolledForLogEvent() {
    if (!logModalEvent) return;
    if (logModalEvent.scheduledStudents.length > 0) {
      setLogStudentIds(logModalEvent.scheduledStudents.map((s) => s.id));
    } else if (logModalEvent.studentId !== null) {
      setLogStudentIds([logModalEvent.studentId]);
    } else {
      setLogStudentIds([]);
    }
  }

  async function handleSubmitLogSession(e: React.FormEvent) {
    e.preventDefault();
    if (!logModalEvent) return;
    setLogModalError(null);

    const trimmed = logPriceOverride.trim();
    if (
      trimmed !== "" &&
      (!Number.isFinite(Number(trimmed)) || Number(trimmed) < 0)
    ) {
      setLogModalError(
        "Rate override must be 0 or greater, or left blank for auto pricing."
      );
      return;
    }

    setSubmitting(true);
    try {
      const isoDatetime = logDateTime.trim()
        ? pacificLocalInputToIso(logDateTime)
        : pacificDateTimeToIso(logModalEvent.date, logModalEvent.startTime);
      const durationPayload = logDuration;
      const pricePayload = trimmed === "" ? null : Number(trimmed);

      const isEditing = logModalEvent.loggedSession !== null;
      const url = isEditing
        ? `/api/sessions/${logModalEvent.loggedSession!.id}`
        : "/api/sessions";
      const method = isEditing ? "PATCH" : "POST";
      const payload = isEditing
        ? {
            studentIds: logStudentIds,
            datetime: isoDatetime,
            duration: durationPayload,
            pricePerStudent: pricePayload,
          }
        : {
            classId: logModalEvent.classId,
            className: logModalEvent.className ?? null,
            classScheduleId: logModalEvent.classScheduleId,
            scheduleOverrideId: logModalEvent.overrideId,
            title: logModalEvent.title,
            studentIds: logStudentIds,
            datetime: isoDatetime,
            duration: durationPayload,
            pricePerStudent: pricePayload,
          };

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLogModalError(data.error ?? "Failed to save session.");
        return;
      }

      const savedTitle = logModalEvent.title;
      const savedDateLabel = formatIsoDateShort(logModalEvent.date);
      setLogModalEvent(null);
      showToast(
        isEditing
          ? `Updated logged session for ${savedTitle} (${savedDateLabel})`
          : `Logged ${savedTitle} (${savedDateLabel}, ${logStudentIds.length} attended)`
      );
      await refreshCurrentWeek();
    } catch {
      setLogModalError("Network error while saving session.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteLoggedSession(ev: CalendarEventDto) {
    if (!ev.loggedSession) return;
    const confirmed = window.confirm(
      `Remove this logged session for ${ev.title} (${formatIsoDateWithWeekday(
        ev.date
      )})? Attendance and billing for this occurrence will be removed.`
    );
    if (!confirmed) return;

    setDeletingLogSession(true);
    setError(null);
    setLogModalError(null);
    try {
      const res = await fetch(`/api/sessions/${ev.loggedSession.id}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error ?? "Failed to remove logged session.";
        if (logModalEvent) setLogModalError(msg);
        else setError(msg);
        return;
      }
      setLogModalEvent(null);
      setSelectedEvent(null);
      showToast(`Unlogged ${ev.title} (${formatIsoDateShort(ev.date)})`);
      await refreshCurrentWeek();
    } catch {
      const msg = "Network error while removing logged session.";
      if (logModalEvent) setLogModalError(msg);
      else setError(msg);
    } finally {
      setDeletingLogSession(false);
    }
  }

  const orderedLogStudents = useMemo(() => {
    if (!logModalEvent) return [];
    const linkedSet = new Set<number>(
      logModalEvent.loggedSession
        ? logModalEvent.loggedSession.studentIds
        : logModalEvent.scheduledStudents.map((s) => s.id)
    );
    if (!logModalEvent.loggedSession && logModalEvent.studentId !== null) {
      linkedSet.add(logModalEvent.studentId);
    }
    return students
      .filter((s) => s.isActive || logStudentIds.includes(s.id))
      .sort((a, b) => {
        const aLinked = linkedSet.has(a.id) ? 0 : 1;
        const bLinked = linkedSet.has(b.id) ? 0 : 1;
        if (aLinked !== bLinked) return aLinked - bLinked;
        return a.name.localeCompare(b.name);
      });
  }, [logModalEvent, students, logStudentIds]);

  const logTrimmedOverride = logPriceOverride.trim();
  const logParsedOverride =
    logTrimmedOverride === "" ? null : Number(logTrimmedOverride);
  const logValidOverride =
    logParsedOverride !== null &&
    Number.isFinite(logParsedOverride) &&
    logParsedOverride >= 0
      ? logParsedOverride
      : null;
  const logAutoRate = getTieredSessionRate(logStudentIds.length, logDuration);
  const logPreviewRate = getEffectiveSessionRate(
    logStudentIds.length,
    logValidOverride,
    logDuration
  );

  useEffect(() => {
    if (!logModalEvent) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setLogModalEvent(null);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [logModalEvent]);

  useEffect(() => {
    if (!cancelDayOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setCancelDayOpen(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [cancelDayOpen]);

  function openIrregularModal(defaults?: {
    date?: string;
    startTime?: string;
    duration?: number;
    ev?: CalendarEventDto;
  }) {
    setError(null);
    setSlotAction(null);
    setSelectedEvent(null);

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
      setIrregDuration(String(snapToAllowedDuration(ev.duration)));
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
      setIrregDuration(String(snapToAllowedDuration(defaults?.duration ?? 60)));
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

  function openCancelDayModal(date?: string) {
    setError(null);
    setSelectedEvent(null);
    setSlotAction(null);
    setCancelDayDate(
      date ?? (isNowInWeek ? nowPacific.date : calendar.weekStart)
    );
    setCancelDayNote("");
    setCancelDayBlockAvail(false);
    setCancelDayOpen(true);
  }

  async function handleUndoCancelDay(
    undo: CancelDayUndoPayload,
    date: string
  ) {
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/schedule-overrides/cancel-day", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(undo),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to undo day cancellation.");
        return;
      }
      showToast(`Restored classes for ${formatIsoDateShort(date)}`);
      await refreshCurrentWeek();
    } catch {
      setError("Network error while undoing day cancellation.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmitCancelDay(e: React.FormEvent) {
    e.preventDefault();
    if (!cancelDayDate) return;
    setSubmitting(true);
    setError(null);
    try {
      const targetDate = cancelDayDate;
      const blockedDay = cancelDayBlockAvail;
      const res = await fetch("/api/schedule-overrides/cancel-day", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          date: targetDate,
          note: cancelDayNote.trim() || null,
          blockAvailability: blockedDay,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to cancel classes for the day.");
        return;
      }
      const cancelledCount = Number(data.cancelledCount ?? 0);
      const skippedLoggedCount = Number(data.skippedLoggedCount ?? 0);
      const undoPayload = data.undo as CancelDayUndoPayload | undefined;
      const parts: string[] = [];
      if (cancelledCount > 0) {
        parts.push(
          `Cancelled ${cancelledCount} class${cancelledCount === 1 ? "" : "es"} on ${formatIsoDateShort(targetDate)}`
        );
      } else {
        parts.push(`No unlogged classes cancelled on ${formatIsoDateShort(targetDate)}`);
      }
      if (blockedDay) parts.push("day marked unavailable");
      if (skippedLoggedCount > 0) {
        parts.push(
          `${skippedLoggedCount} logged kept`
        );
      }
      const canUndo =
        Boolean(undoPayload) &&
        (undoPayload!.createdCancelIds.length > 0 ||
          undoPayload!.replacedReschedules.length > 0 ||
          undoPayload!.deletedIrregulars.length > 0 ||
          undoPayload!.createdAvailabilityOverrideId !== null);
      setCancelDayOpen(false);
      setSubmitting(false);
      showToast(
        parts.join(" · "),
        canUndo && undoPayload
          ? {
              undoLabel: "Undo",
              onUndo: () => handleUndoCancelDay(undoPayload, targetDate),
            }
          : undefined
      );
      await refreshCurrentWeek();
    } catch {
      setError("Network error while cancelling day's classes.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRestoreCancelledDay(date: string) {
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/schedule-overrides/cancel-day?date=${encodeURIComponent(date)}`,
        { method: "DELETE" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to restore cancelled classes.");
        return;
      }
      const restoredCount = Number(data.restoredCount ?? 0);
      setCancelDayOpen(false);
      showToast(
        `Restored ${restoredCount} cancelled class${restoredCount === 1 ? "" : "es"} on ${formatIsoDateShort(date)}`
      );
      await refreshCurrentWeek();
    } catch {
      setError("Network error while restoring cancelled classes.");
    } finally {
      setSubmitting(false);
    }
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
    setSlotAction(null);
    if (cls) {
      setClassForm({
        id: cls.id,
        name: cls.name,
        type: cls.type,
        location: cls.location,
        capacity: String(cls.capacity),
        duration: String(snapToAllowedDuration(cls.duration)),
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
      const cancelledTitle = selectedEvent.title;
      const cancelledOrigDate = selectedEvent.originalDate;
      const createdId: number | undefined = data.overrides?.[0]?.id;
      const undoScope: "single" | "series" = wks > 1 ? "series" : "single";
      setSelectedEvent(null);
      setSubmitting(false);
      showToast(
        wks > 1
          ? `Cancelled ${cancelledTitle} for ${wks} weeks`
          : `Cancelled ${cancelledTitle} for ${formatIsoDateShort(cancelledOrigDate)}`,
        typeof createdId === "number"
          ? {
              undoLabel: "Undo",
              onUndo: () =>
                handleDeleteScheduleOverride(
                  createdId,
                  undoScope,
                  wks > 1
                    ? `Restored ${cancelledTitle} (${wks} weeks)`
                    : `Restored ${cancelledTitle} for ${formatIsoDateShort(cancelledOrigDate)}`
                ),
            }
          : undefined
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
          setError(data.error ?? "Failed to delete session.");
          return;
        }
        const restorePayload = {
          kind: "irregular" as const,
          classId: ev.classId,
          studentId: ev.studentId,
          title: ev.title,
          location: ev.location,
          targetDate: ev.date,
          targetStartTime: ev.startTime,
          duration: snapToAllowedDuration(ev.duration),
          repeatWeeks: 1,
          note: ev.note,
        };
        setSubmitting(false);
        showToast(`Deleted ${ev.title}`, {
          undoLabel: "Undo",
          onUndo: async () => {
            setSubmitting(true);
            setError(null);
            try {
              const undoRes = await fetch("/api/schedule-overrides", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(restorePayload),
              });
              const undoData = await undoRes.json().catch(() => ({}));
              if (!undoRes.ok) {
                setError(undoData.error ?? "Failed to restore session.");
                return;
              }
              setSubmitting(false);
              showToast(`Restored ${ev.title}`);
              await refreshCurrentWeek();
            } catch {
              setError("Network error while restoring session.");
            } finally {
              setSubmitting(false);
            }
          },
        });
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
        const createdId: number | undefined = data.overrides?.[0]?.id;
        const origDate = ev.originalDate;
        setSubmitting(false);
        showToast(
          `Cancelled ${ev.title} for ${formatIsoDateShort(origDate)}`,
          typeof createdId === "number"
            ? {
                undoLabel: "Undo",
                onUndo: () =>
                  handleDeleteScheduleOverride(
                    createdId,
                    "single",
                    `Restored ${ev.title} for ${formatIsoDateShort(origDate)}`
                  ),
              }
            : undefined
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

  const handleResizeEventDuration = useCallback(
    async (ev: CalendarEventDto, nextDuration: AllowedDuration) => {
      if (!dbReady || ev.duration === nextDuration) return;
      setSavingResize({ key: ev.key, duration: nextDuration });
      setSubmitting(true);
      setError(null);
      try {
        let res: Response;
        let successMsg: string;

        if (ev.source === "irregular" && ev.overrideId !== null) {
          res = await fetch(
            `/api/schedule-overrides/${ev.overrideId}?scope=single`,
            {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ duration: nextDuration }),
            }
          );
          successMsg = `Resized ${ev.title} to ${nextDuration} min`;
        } else if (ev.source === "rescheduled" && ev.overrideId !== null) {
          const matchedClass =
            ev.classId !== null
              ? classes.find((c) => c.id === ev.classId)
              : undefined;
          if (
            ev.movedFromLabel === null &&
            !ev.note &&
            matchedClass &&
            matchedClass.duration === nextDuration
          ) {
            res = await fetch(
              `/api/schedule-overrides/${ev.overrideId}?scope=single`,
              { method: "DELETE" }
            );
            successMsg = `Restored ${ev.title} to ${nextDuration} min`;
          } else {
            res = await fetch(
              `/api/schedule-overrides/${ev.overrideId}?scope=single`,
              {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ duration: nextDuration }),
              }
            );
            successMsg = `Resized ${ev.title} to ${nextDuration} min`;
          }
        } else if (
          ev.source === "permanent" &&
          ev.classScheduleId !== null &&
          ev.originalDate !== null
        ) {
          res = await fetch("/api/schedule-overrides", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              kind: "reschedule",
              classScheduleId: ev.classScheduleId,
              originalDate: ev.originalDate,
              targetDate: ev.date,
              targetStartTime: ev.startTime,
              duration: nextDuration,
              repeatWeeks: 1,
              note: null,
            }),
          });
          successMsg = `Resized ${ev.title} to ${nextDuration} min (${formatIsoDateShort(ev.date)})`;
        } else {
          return;
        }

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(data.error ?? "Failed to update class duration.");
          return;
        }
        showToast(successMsg);
        await refreshCurrentWeek();
      } catch {
        setError("Network error while updating class duration.");
      } finally {
        setSavingResize(null);
        setSubmitting(false);
      }
    },
    [classes, dbReady, refreshCurrentWeek, showToast]
  );

  const isDraggingResize = resizeState !== null;

  useEffect(() => {
    resizeStateRef.current = resizeState;
  }, [resizeState]);

  useEffect(() => {
    if (!isDraggingResize) return;

    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = "ns-resize";
    document.body.style.userSelect = "none";

    function handlePointerMove(e: PointerEvent) {
      const current = resizeStateRef.current;
      if (!current) return;
      const deltaY = e.clientY - current.startY;
      const rawMinutes = current.initialDuration + (deltaY / HOUR_HEIGHT) * 60;
      const snapped: AllowedDuration = rawMinutes < 45 ? 30 : 60;
      if (snapped !== current.previewDuration) {
        const next: EventResizeState = {
          ...current,
          previewDuration: snapped,
        };
        resizeStateRef.current = next;
        setResizeState(next);
      }
    }

    function finishResize(commit: boolean) {
      const current = resizeStateRef.current;
      resizeStateRef.current = null;
      setResizeState(null);

      suppressEventClickRef.current = true;
      window.setTimeout(() => {
        suppressEventClickRef.current = false;
      }, 0);

      if (commit && current && current.previewDuration !== current.ev.duration) {
        void handleResizeEventDuration(current.ev, current.previewDuration);
      }
    }

    const onUp = () => finishResize(true);
    const onCancel = () => finishResize(false);

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);

    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
  }, [isDraggingResize, handleResizeEventDuration]);

  function startEventResize(e: React.PointerEvent, ev: CalendarEventDto) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (!dbReady || submitting || dragStateRef.current !== null) return;
    e.preventDefault();
    e.stopPropagation();
    const initial: EventResizeState = {
      ev,
      startY: e.clientY,
      initialDuration: ev.duration,
      previewDuration: snapToAllowedDuration(ev.duration),
    };
    resizeStateRef.current = initial;
    setResizeState(initial);
  }

  const handleDropMoveEvent = useCallback(
    async (
      ev: CalendarEventDto,
      targetDate: string,
      targetStartTime: string
    ) => {
      if (
        !dbReady ||
        (ev.date === targetDate && ev.startTime === targetStartTime)
      ) {
        return;
      }
      const targetStartMin = timeToMinutes(targetStartTime);
      setSavingMove({
        key: ev.key,
        date: targetDate,
        startMin: targetStartMin,
        startTime: targetStartTime,
      });
      setSubmitting(true);
      setError(null);
      try {
        let res: Response;
        let successMsg: string;

        if (
          ev.source === "permanent" &&
          ev.classScheduleId !== null &&
          ev.originalDate !== null
        ) {
          res = await fetch("/api/schedule-overrides", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              kind: "reschedule",
              classScheduleId: ev.classScheduleId,
              originalDate: ev.originalDate,
              targetDate,
              targetStartTime,
              duration: null,
              repeatWeeks: 1,
              note: null,
            }),
          });
          successMsg = `Moved ${ev.title} to ${formatIsoDateWithWeekday(targetDate)}, ${formatTime12h(targetStartTime)}`;
        } else if (ev.source === "rescheduled" && ev.overrideId !== null) {
          const matchedClass =
            ev.classId !== null
              ? classes.find((c) => c.id === ev.classId)
              : undefined;
          const returnedToOriginal =
            targetDate === ev.originalDate &&
            targetStartTime === ev.originalStartTime &&
            !ev.note &&
            (!matchedClass || matchedClass.duration === ev.duration);

          if (returnedToOriginal) {
            res = await fetch(
              `/api/schedule-overrides/${ev.overrideId}?scope=single`,
              { method: "DELETE" }
            );
            successMsg = `Restored ${ev.title} to its usual time`;
          } else {
            res = await fetch(
              `/api/schedule-overrides/${ev.overrideId}?scope=single`,
              {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ targetDate, targetStartTime }),
              }
            );
            successMsg = `Moved ${ev.title} to ${formatIsoDateWithWeekday(targetDate)}, ${formatTime12h(targetStartTime)}`;
          }
        } else if (ev.source === "irregular" && ev.overrideId !== null) {
          res = await fetch(
            `/api/schedule-overrides/${ev.overrideId}?scope=single`,
            {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ targetDate, targetStartTime }),
            }
          );
          successMsg = `Moved ${ev.title} to ${formatIsoDateWithWeekday(targetDate)}, ${formatTime12h(targetStartTime)}`;
        } else {
          return;
        }

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(data.error ?? "Failed to move class.");
          return;
        }
        showToast(successMsg);
        await refreshCurrentWeek();
      } catch {
        setError("Network error while moving class.");
      } finally {
        setSavingMove(null);
        setSubmitting(false);
      }
    },
    [classes, dbReady, refreshCurrentWeek, showToast]
  );

  const hasDragSession = dragState !== null;
  const isDragActive = Boolean(dragState?.activated);

  useEffect(() => {
    dragStateRef.current = dragState;
  }, [dragState]);

  useEffect(() => {
    if (!isDragActive) return;

    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = "grabbing";
    document.body.style.userSelect = "none";

    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
    };
  }, [isDragActive]);

  useEffect(() => {
    if (!hasDragSession) return;

    function resolveTargetColumn(clientX: number): {
      date: string;
      rect: DOMRect;
    } | null {
      const days = calendarDaysRef.current;
      if (days.length === 0) return null;

      let firstEntry: { date: string; rect: DOMRect } | null = null;
      let lastEntry: { date: string; rect: DOMRect } | null = null;

      for (const day of days) {
        const el = dayColRefs.current.get(day.date);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (!firstEntry) firstEntry = { date: day.date, rect };
        lastEntry = { date: day.date, rect };
        if (clientX >= rect.left && clientX <= rect.right) {
          return { date: day.date, rect };
        }
      }

      if (firstEntry && clientX < firstEntry.rect.left) return firstEntry;
      return lastEntry;
    }

    function handlePointerMove(e: PointerEvent) {
      const current = dragStateRef.current;
      if (!current || e.pointerId !== current.pointerId) return;

      const dist = Math.hypot(
        e.clientX - current.startX,
        e.clientY - current.startY
      );
      const nextActivated = current.activated || dist >= DRAG_THRESHOLD_PX;
      if (!nextActivated) return;

      const targetCol = resolveTargetColumn(e.clientX);
      if (!targetCol) return;

      const { minHour: gridMinHour, maxHour: gridMaxHour } =
        gridHoursRef.current;
      const rawMin =
        gridMinHour * 60 +
        ((e.clientY - targetCol.rect.top - current.grabOffsetY) / HOUR_HEIGHT) *
          60;
      const snappedMin = Math.round(rawMin / DRAG_SNAP_MINUTES) * DRAG_SNAP_MINUTES;
      const maxStartMin = Math.min(
        Math.max(
          gridMinHour * 60,
          Math.min(gridMaxHour * 60, 1440) - current.ev.duration
        ),
        1425
      );
      const clampedMin = Math.max(
        gridMinHour * 60,
        Math.min(maxStartMin, snappedMin)
      );

      if (
        nextActivated !== current.activated ||
        targetCol.date !== current.previewDate ||
        clampedMin !== current.previewStartMin
      ) {
        const next: EventDragState = {
          ...current,
          activated: nextActivated,
          previewDate: targetCol.date,
          previewStartMin: clampedMin,
          previewStartTime: minutesToHHMM(clampedMin),
        };
        dragStateRef.current = next;
        setDragState(next);
      }
    }

    function finishDrag(commit: boolean) {
      const current = dragStateRef.current;
      dragStateRef.current = null;
      setDragState(null);

      if (current?.activated) {
        suppressEventClickRef.current = true;
        window.setTimeout(() => {
          suppressEventClickRef.current = false;
        }, 0);

        if (
          commit &&
          (current.previewDate !== current.ev.date ||
            current.previewStartTime !== current.ev.startTime)
        ) {
          void handleDropMoveEvent(
            current.ev,
            current.previewDate,
            current.previewStartTime
          );
        }
      }
    }

    const onUp = (e: PointerEvent) => {
      const current = dragStateRef.current;
      if (!current || e.pointerId !== current.pointerId) return;
      finishDrag(true);
    };
    const onCancel = (e: PointerEvent) => {
      const current = dragStateRef.current;
      if (!current || e.pointerId !== current.pointerId) return;
      finishDrag(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finishDrag(false);
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [hasDragSession, handleDropMoveEvent]);

  function startEventDrag(e: React.PointerEvent, ev: CalendarEventDto) {
    if (
      !dbReady ||
      submitting ||
      resizeState !== null ||
      ev.loggedSession !== null
    ) {
      return;
    }
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (
      (e.target as HTMLElement | null)?.closest(
        "button, a, .cal-event-resize-handle"
      )
    ) {
      return;
    }
    if (e.pointerType === "mouse") {
      e.preventDefault();
    }
    const grabOffsetY =
      e.clientY - (e.currentTarget as HTMLElement).getBoundingClientRect().top;
    const initial: EventDragState = {
      ev,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      grabOffsetY,
      activated: false,
      previewDate: ev.date,
      previewStartMin: ev.startMin,
      previewStartTime: ev.startTime,
    };
    dragStateRef.current = initial;
    setDragState(initial);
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
        setError(data.error ?? "Failed to save session.");
        return;
      }
      setIrregularOpen(false);
      const wks = Number(irregRepeatWeeks);
      showToast(
        editingIrregularId !== null
          ? editScope === "series"
            ? "Updated session series"
            : "Updated session"
          : wks > 1
            ? `Added session for ${wks} weeks`
            : "Added session"
      );
      await refreshCurrentWeek();
    } catch {
      setError("Network error while saving session.");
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
            className="btn btn-primary btn-sm"
            disabled={!dbReady}
            onClick={() => openIrregularModal()}
          >
            + Add Session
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
        <div
          className={`banner banner-ok cal-toast-banner${
            selectedEvent ? " cal-toast-banner-modal" : ""
          }`}
          role="status"
          style={{ marginBottom: 0 }}
        >
          <span>{toast.message}</span>
          {toast.onUndo && (
            <button
              type="button"
              className="btn btn-secondary btn-xs cal-toast-undo"
              disabled={submitting || rosterBusy}
              onClick={() => {
                const fn = toast.onUndo;
                if (toastTimerRef.current !== null) {
                  window.clearTimeout(toastTimerRef.current);
                  toastTimerRef.current = null;
                }
                setToast(null);
                if (fn) void fn();
              }}
            >
              {toast.undoLabel ?? "Undo"}
            </button>
          )}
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
            <span className="week-legend-group-label">Future:</span>
            <span
              className="week-legend-item"
              title="Future class with open spots"
            >
              <span className="week-legend-dot cal-dot-future-available" />
              Available
            </span>
            <span
              className="week-legend-item"
              title="Future class at capacity or booked session"
            >
              <span className="week-legend-dot cal-dot-future-full" />
              Full
            </span>
            <span className="week-legend-sep" aria-hidden="true">
              ·
            </span>
            <span className="week-legend-group-label">Past:</span>
            <span
              className="week-legend-item"
              title="Completed and logged session"
            >
              <span className="week-legend-dot cal-dot-past-logged" />
              Logged
            </span>
            <span
              className="week-legend-item"
              title="Past class not yet logged"
            >
              <span className="week-legend-dot cal-dot-past-unlogged" />
              Not logged
            </span>
            <span className="week-legend-sep" aria-hidden="true">
              ·
            </span>
            <span className="week-legend-item">
              <span className="week-legend-dot cal-dot-available" />
              Open slot
            </span>
            <span className="week-legend-item">
              <span className="week-legend-dot cal-dot-unavailable" />
              Unavailable
            </span>
          </div>
          <div className="cal-stats tabular">
            <span>{totalEvents} classes</span>
            <span>·</span>
            <span>{loggedCount} logged</span>
            {unloggedPastCount > 0 && (
              <>
                <span>·</span>
                <span className="cal-stat-alert">
                  {unloggedPastCount} not logged
                </span>
              </>
            )}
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
                const cancellableCount = day.events.filter(
                  (ev) => ev.loggedSession === null
                ).length;
                const cancelledCount = day.ghostEvents.filter(
                  (g) => g.kind === "cancelled"
                ).length;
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
                    <div className="cal-day-head-right">
                      {count > 0 && (
                        <span className="week-day-count tabular">{count}</span>
                      )}
                      {dbReady && cancelledCount > 0 && (
                        <button
                          type="button"
                          className="cal-day-restore-btn tabular"
                          disabled={submitting}
                          title={`${cancelledCount} cancelled on ${day.shortDay} ${day.dateLabel} — click to restore or manage`}
                          aria-label={`Manage ${cancelledCount} cancelled classes on ${day.shortDay} ${day.dateLabel}`}
                          onClick={() => openCancelDayModal(day.date)}
                        >
                          ↺ {cancelledCount}
                        </button>
                      )}
                      {dbReady && cancellableCount > 0 && (
                        <button
                          type="button"
                          className="cal-day-cancel-btn"
                          disabled={submitting}
                          title={`Cancel all ${cancellableCount} classes on ${day.shortDay} ${day.dateLabel}`}
                          aria-label={`Cancel all classes on ${day.shortDay} ${day.dateLabel}`}
                          onClick={() => openCancelDayModal(day.date)}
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
                      )}
                    </div>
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
                const isDropTargetDay =
                  Boolean(dragState?.activated) &&
                  dragState?.previewDate === day.date;
                return (
                  <div
                    key={day.date}
                    ref={(el) => {
                      if (el) dayColRefs.current.set(day.date, el);
                      else dayColRefs.current.delete(day.date);
                    }}
                    className={`week-day-col cal-day-col-unavail${
                      day.isToday ? " cal-day-col-today" : ""
                    }${isDropTargetDay ? " cal-day-col-drop-target" : ""}`}
                    onDoubleClick={(e) => {
                      if (!dbReady || submitting) return;
                      if (
                        (e.target as HTMLElement | null)?.closest(
                          ".week-event, .cal-avail-slot"
                        )
                      ) {
                        return;
                      }
                      const rawMin =
                        minHour * 60 +
                        ((e.clientY -
                          e.currentTarget.getBoundingClientRect().top) /
                          HOUR_HEIGHT) *
                          60;
                      const snappedMin =
                        Math.floor(rawMin / DRAG_SNAP_MINUTES) *
                        DRAG_SNAP_MINUTES;
                      const maxMin = Math.min(maxHour * 60 - 30, 1410);
                      const clampedMin = Math.max(
                        minHour * 60,
                        Math.min(maxMin, snappedMin)
                      );
                      openIrregularModal({
                        date: day.date,
                        startTime: minutesToHHMM(clampedMin),
                        duration: 60,
                      });
                    }}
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
                            )}). Click to add a session or block.`}
                            onClick={(e) => {
                              const offsetY =
                                e.clientY -
                                e.currentTarget.getBoundingClientRect().top;
                              const offsetMin =
                                Math.floor(
                                  ((offsetY / HOUR_HEIGHT) * 60) /
                                    DRAG_SNAP_MINUTES
                                ) * DRAG_SNAP_MINUTES;
                              const maxStart = Math.max(
                                slot.startMin,
                                slot.endMin - 30
                              );
                              const snappedStartMin = Math.max(
                                slot.startMin,
                                Math.min(maxStart, slot.startMin + offsetMin)
                              );
                              setSlotAction({
                                date: day.date,
                                slot,
                                clickedStartTime: minutesToHHMM(snappedStartMin),
                              });
                            }}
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

                    {/* Layer 3: Scheduled events */}
                    {dayEvents.map((ev) => {
                      const isResizing = resizeState?.ev.key === ev.key;
                      const isDragOrigin =
                        Boolean(dragState?.activated) &&
                        dragState?.ev.key === ev.key;
                      const activeOverrideDuration = isResizing
                        ? resizeState.previewDuration
                        : savingResize?.key === ev.key
                          ? savingResize.duration
                          : null;
                      const displayDuration =
                        activeOverrideDuration ?? ev.duration;
                      const topPx =
                        ((ev.startMin - minHour * 60) / 60) * HOUR_HEIGHT;
                      const heightPx = Math.max(
                        30,
                        (displayDuration / 60) * HOUR_HEIGHT - 2
                      );
                      const widthPct = 100 / ev.colCount;
                      const leftPct = ev.colIndex * widthPct;
                      const timeLabel = formatStartWithDuration(
                        ev.startTime,
                        displayDuration
                      );
                      const visualState = getEventVisualState(
                        ev,
                        nowPacific.date,
                        nowPacific.minutesFromMidnight
                      );
                      const isLogged = ev.loggedSession !== null;
                      const isDraggable = dbReady && !isLogged;
                      const stateClass = getEventStateClass(visualState);
                      const ultraCompact = heightPx < 42;
                      const isFuture =
                        visualState === "future-available" ||
                        visualState === "future-full";
                      const scheduledStudents = getScheduledStudents(ev);
                      const scheduledCount = scheduledStudents.length;
                      const loggedStudents = ev.loggedSession?.students ?? null;
                      const loggedCount = loggedStudents
                        ? loggedStudents.length
                        : null;
                      const studentSummaryTooltip = isLogged
                        ? ` · ${loggedCount} logged${
                            loggedStudents!.length > 0
                              ? `: ${loggedStudents!.map((s) => s.name).join(", ")}`
                              : ""
                          }`
                        : ` · ${scheduledCount} scheduled${
                            scheduledStudents.length > 0
                              ? `: ${scheduledStudents.map((s) => s.name).join(", ")}`
                              : ""
                          }`;
                      const statusTitleSuffix = isLogged
                        ? studentSummaryTooltip
                        : visualState === "past-unlogged"
                          ? ` · Not logged${studentSummaryTooltip}`
                          : visualState === "future-full"
                            ? ev.capacity !== null
                              ? ` · Full (${scheduledCount}/${ev.capacity})${
                                  scheduledStudents.length > 0
                                    ? `: ${scheduledStudents.map((s) => s.name).join(", ")}`
                                    : ""
                                }`
                              : ` · Booked${studentSummaryTooltip}`
                            : ` · Available (${scheduledCount}/${ev.capacity})${
                                scheduledStudents.length > 0
                                  ? `: ${scheduledStudents.map((s) => s.name).join(", ")}`
                                  : ""
                              }`;

                      return (
                        <div
                          key={ev.key}
                          role="button"
                          tabIndex={0}
                          onPointerDown={(e) => startEventDrag(e, ev)}
                          onClick={() => {
                            if (suppressEventClickRef.current) return;
                            openEventModal(ev);
                          }}
                          onKeyDown={(e) => {
                            if (
                              e.target === e.currentTarget &&
                              (e.key === "Enter" || e.key === " ")
                            ) {
                              e.preventDefault();
                              openEventModal(ev);
                            }
                          }}
                          className={`week-event ${stateClass}${
                            ultraCompact ? " cal-event-compact" : ""
                          } cal-event-has-log${
                            isResizing ? " cal-event-resizing" : ""
                          }${isDraggable ? " cal-event-draggable" : ""}${
                            isDragOrigin ? " cal-event-drag-origin" : ""
                          }`}
                          style={{
                            top: topPx + 1,
                            height: heightPx,
                            left: `calc(${leftPct}% + 3px)`,
                            width: `calc(${widthPct}% - 6px)`,
                          }}
                          title={
                            isLogged
                              ? `${ev.title} — ${day.shortDay} ${day.dateLabel}, ${timeLabel}${studentSummaryTooltip} · ${formatCurrency(ev.loggedSession!.effectiveRatePerStudent)}/student. Click for session details.`
                              : `${ev.title} — ${day.shortDay} ${day.dateLabel}, ${timeLabel}${statusTitleSuffix}${
                                  ev.outsideAvailability
                                    ? " (outside usual hours)"
                                    : ""
                                }${
                                  ev.movedFromLabel
                                    ? ` (moved from ${ev.movedFromLabel})`
                                    : ""
                                }. ${
                                  isDraggable
                                    ? "Drag to move or click for options."
                                    : "Click for options."
                                }`
                          }
                        >
                          {!isLogged && (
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
                          )}

                          <button
                            type="button"
                            className={`cal-event-action-btn cal-event-action-check${
                              isLogged ? " cal-event-action-check-logged" : ""
                            }`}
                            disabled={!dbReady}
                            onClick={(e) => {
                              e.stopPropagation();
                              openLogSessionModal(ev);
                            }}
                            title={
                              isLogged
                                ? `Logged (${ev.loggedSession!.students.length} attended) — click to edit`
                                : `Log session for ${ev.title}`
                            }
                            aria-label={
                              isLogged
                                ? `Edit logged session for ${ev.title} on ${day.dateLabel}`
                                : `Log session for ${ev.title} on ${day.dateLabel}`
                            }
                          >
                            <svg
                              width="10"
                              height="10"
                              viewBox="0 0 16 16"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.4"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <path d="M3 8.5l3.5 3.5L13 4.5" />
                            </svg>
                          </button>

                          <div className="cal-event-content">
                            {ultraCompact ? (
                              <div className="cal-event-inline">
                                <span className="week-event-title cal-inline-title">
                                  {isLogged ? "✓ " : ""}
                                  {ev.title}
                                </span>
                                <span className="week-event-time tabular">
                                  {formatStartWithDuration(
                                    ev.startTime,
                                    displayDuration
                                  )}
                                </span>
                                <span
                                  className={`cal-pill tabular ${
                                    isLogged
                                      ? "cal-pill-logged"
                                      : visualState === "past-unlogged"
                                        ? "cal-pill-unlogged"
                                        : visualState === "future-full"
                                          ? "cal-pill-full"
                                          : "cal-pill-cap"
                                  }`}
                                >
                                  {isLogged
                                    ? String(loggedCount)
                                    : String(scheduledCount)}
                                </span>
                              </div>
                            ) : (
                              <>
                                <div className="week-event-top">
                                  <span className="week-event-time tabular">
                                    {timeLabel}
                                  </span>
                                  {visualState === "past-logged" && (
                                    <span className="cal-pill cal-pill-logged tabular">
                                      {String(loggedCount)}
                                    </span>
                                  )}
                                  {isFuture &&
                                    ev.source === "irregular" &&
                                    ev.capacity === null && (
                                      <span className="cal-pill cal-pill-full">
                                        Irreg
                                      </span>
                                    )}
                                  {isFuture &&
                                    ev.source === "rescheduled" &&
                                    ev.colCount === 1 && (
                                      <span className="cal-pill cal-pill-moved">
                                        {ev.movedFromLabel === null
                                          ? `${displayDuration}m`
                                          : "Moved"}
                                      </span>
                                    )}
                                  {ev.source === "permanent" &&
                                    ev.outsideAvailability &&
                                    ev.colCount === 1 &&
                                    !isLogged &&
                                    visualState !== "past-unlogged" && (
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
                                {heightPx >= 54 && (
                                  <div className="week-event-meta">
                                    {isLogged
                                      ? `${loggedCount} ${loggedCount === 1 ? "student" : "students"}${
                                          loggedCount && loggedCount > 0
                                            ? ` · ${formatCurrency(ev.loggedSession!.effectiveRatePerStudent)}/ea`
                                            : ""
                                        }`
                                      : `${scheduledCount} ${scheduledCount === 1 ? "student" : "students"}${
                                          ev.source === "rescheduled" &&
                                          ev.movedFromLabel
                                            ? " · moved"
                                            : ev.source === "irregular" &&
                                                ev.studentName
                                              ? ` · ${ev.studentName}`
                                              : ""
                                        }`}
                                  </div>
                                )}
                              </>
                            )}
                          </div>

                          {dbReady && !isLogged && (
                            <div
                              className="cal-event-resize-handle"
                              role="separator"
                              tabIndex={0}
                              aria-orientation="horizontal"
                              aria-label={`Drag to resize ${ev.title} to 30 or 60 minutes`}
                              title="Drag bottom edge to snap to 30 or 60 min"
                              onPointerDown={(e) => startEventResize(e, ev)}
                              onClick={(e) => e.stopPropagation()}
                              onKeyDown={(e) => {
                                if (
                                  e.key === "ArrowUp" ||
                                  e.key === "ArrowDown"
                                ) {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  const target: AllowedDuration =
                                    e.key === "ArrowUp" ? 30 : 60;
                                  if (target !== ev.duration) {
                                    void handleResizeEventDuration(ev, target);
                                  }
                                }
                              }}
                            >
                              <span
                                className="cal-event-resize-grip"
                                aria-hidden="true"
                              />
                            </div>
                          )}

                          {isResizing && (
                            <span
                              className="cal-event-resize-badge tabular"
                              aria-live="polite"
                            >
                              {displayDuration} min
                            </span>
                          )}
                        </div>
                      );
                    })}
                    {/* Drag-and-drop live snapped preview */}
                    {isDropTargetDay &&
                      dragState &&
                      (() => {
                        const previewTop =
                          ((dragState.previewStartMin - minHour * 60) / 60) *
                            HOUR_HEIGHT +
                          1;
                        const previewHeight = Math.max(
                          30,
                          (dragState.ev.duration / 60) * HOUR_HEIGHT - 2
                        );
                        const previewTimeLabel = formatStartWithDuration(
                          dragState.previewStartTime,
                          dragState.ev.duration
                        );
                        const previewStateClass = getEventStateClass(
                          getEventVisualState(
                            {
                              ...dragState.ev,
                              date: day.date,
                              endMin: Math.min(
                                1440,
                                dragState.previewStartMin +
                                  dragState.ev.duration
                              ),
                            },
                            nowPacific.date,
                            nowPacific.minutesFromMidnight
                          )
                        );
                        return (
                          <div
                            className={`week-event ${previewStateClass} cal-drag-preview`}
                            style={{
                              top: previewTop,
                              height: previewHeight,
                            }}
                            aria-hidden="true"
                          >
                            <span className="cal-drag-time-badge tabular">
                              {day.shortDay} · {previewTimeLabel}
                            </span>
                            <div className="cal-event-content">
                              <div className="week-event-top">
                                <span className="week-event-time tabular">
                                  {previewTimeLabel}
                                </span>
                              </div>
                              <div className="week-event-title">
                                {dragState.ev.title}
                              </div>
                            </div>
                          </div>
                        );
                      })()}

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
              Click any open slot to add a session.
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
                          duration: slot.durationMin < 60 ? 30 : 60,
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
                      startTime: slotAction.clickedStartTime,
                      duration: slotAction.slot.durationMin < 60 ? 30 : 60,
                    })
                  }
                >
                  Add Session Here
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
          onClick={closeEventModal}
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
                  {formatStartWithDuration(
                    selectedEvent.startTime,
                    selectedEvent.duration
                  )}{" "}
                  ({calendar.timezoneAbbr})
                </div>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={closeEventModal}
              >
                Close
              </button>
            </div>
            <div className="modal-body section-stack">
              <div className="chips">
                {(() => {
                  const st = getEventVisualState(
                    selectedEvent,
                    nowPacific.date,
                    nowPacific.minutesFromMidnight
                  );
                  const selectedScheduledCount =
                    getScheduledStudents(selectedEvent).length;
                  if (st === "past-logged") {
                    return (
                      <span className="badge badge-green">
                        ✓ Logged · {selectedEvent.loggedSession!.students.length}{" "}
                        attended
                      </span>
                    );
                  }
                  if (st === "past-unlogged") {
                    return (
                      <span className="badge badge-err tabular">
                        Not logged · {selectedScheduledCount} scheduled
                      </span>
                    );
                  }
                  if (st === "future-full") {
                    return (
                      <span className="badge badge-brass tabular">
                        {selectedEvent.capacity !== null
                          ? `Full (${selectedScheduledCount}/${selectedEvent.capacity})`
                          : "Booked"}
                      </span>
                    );
                  }
                  return (
                    <span className="badge badge-info tabular">
                      Open spots ({selectedScheduledCount}/
                      {selectedEvent.capacity})
                    </span>
                  );
                })()}
                {selectedEvent.loggedSession ? (
                  <>
                    <span className="badge badge-neutral tabular">
                      {selectedEvent.duration} min
                    </span>
                    <span className="badge badge-neutral">
                      {selectedEvent.location}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="badge badge-neutral">
                      {selectedEvent.source === "rescheduled"
                        ? selectedEvent.movedFromLabel === null
                          ? "Duration override"
                          : "Temporarily moved"
                        : selectedEvent.source === "irregular"
                          ? "Added session"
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
                  </>
                )}
              </div>

              {selectedEvent.loggedSession ? (
                    <div className="cal-logged-summary">
                      <div className="cal-logged-summary-row">
                        <strong>
                          Logged Students (
                          {selectedEvent.loggedSession.students.length})
                        </strong>
                        <span className="tabular sub-text">
                          {selectedEvent.loggedSession.effectiveDuration ??
                            selectedEvent.duration}{" "}
                          min ·{" "}
                          {formatCurrency(
                            selectedEvent.loggedSession.effectiveRatePerStudent
                          )}
                          /student
                          {selectedEvent.loggedSession
                            .pricePerStudentOverride !== null
                            ? " (custom)"
                            : " (auto)"}
                          {selectedEvent.loggedSession.students.length > 0
                            ? ` · ${formatCurrency(
                                selectedEvent.loggedSession
                                  .effectiveRatePerStudent *
                                  selectedEvent.loggedSession.students.length
                              )} total`
                            : ""}
                        </span>
                      </div>
                      {selectedEvent.loggedSession.students.length > 0 ? (
                        <div className="chips" style={{ marginTop: 6 }}>
                          {selectedEvent.loggedSession.students.map((st) => (
                            <Link
                              key={st.id}
                              href={`/students/${st.id}`}
                              className="badge badge-green cal-student-link"
                            >
                              {st.name}
                            </Link>
                          ))}
                        </div>
                      ) : (
                        <span
                          className="sub-text"
                          style={{ marginTop: 4, display: "block" }}
                        >
                          No attendees recorded
                        </span>
                      )}
                    </div>
              ) : (
                  <div className="cal-logged-summary">
                    <div className="cal-logged-summary-row">
                      <div
                        style={{
                          display: "flex",
                          alignItems: "baseline",
                          gap: 8,
                          flexWrap: "wrap",
                        }}
                      >
                        <strong>Scheduled Students</strong>
                        {canEditSelectedRoster && (
                          <span className="cal-roster-scope-hint">
                            This date only
                          </span>
                        )}
                      </div>
                      <span className="tabular sub-text">
                        {selectedEvent.capacity !== null
                          ? `${selectedScheduledStudents.length} / ${selectedEvent.capacity} enrolled`
                          : `${selectedScheduledStudents.length} ${selectedScheduledStudents.length === 1 ? "student" : "students"}`}
                      </span>
                    </div>

                    {rosterError && (
                      <div
                        className="banner banner-err"
                        role="alert"
                        style={{
                          marginTop: 8,
                          marginBottom: 0,
                          padding: "7px 10px",
                          fontSize: "0.82rem",
                        }}
                      >
                        <span>{rosterError}</span>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => setRosterError(null)}
                        >
                          Dismiss
                        </button>
                      </div>
                    )}

                    {selectedScheduledStudents.length > 0 ? (
                      <div className="chips" style={{ marginTop: 8 }}>
                        {selectedScheduledStudents.map((st) => {
                          const isTemp =
                            st.enrollmentSource === "temp_add" ||
                            st.enrollmentSource === "temp_switch";
                          const isMultiDay =
                            Boolean(st.overrideStartDate) &&
                            Boolean(st.overrideEndDate) &&
                            st.overrideStartDate !== st.overrideEndDate;
                          const suffix =
                            st.enrollmentSource === "temp_switch" &&
                            st.replacedClassName
                              ? ` · from ${st.replacedClassName}`
                              : isTemp
                                ? " · temp"
                                : "";
                          const tooltipParts: string[] = [];
                          if (st.overrideNote) {
                            tooltipParts.push(st.overrideNote);
                          }
                          if (isMultiDay) {
                            tooltipParts.push(
                              `Temporary range: ${formatIsoDateShort(st.overrideStartDate!)} – ${formatIsoDateShort(st.overrideEndDate!)}`
                            );
                          }
                          const tooltip =
                            tooltipParts.length > 0
                              ? tooltipParts.join(" · ")
                              : undefined;

                          if (
                            canEditSelectedRoster &&
                            st.enrollmentSource !== "irregular"
                          ) {
                            const isSwitchingThis =
                              switchingStudent?.id === st.id;
                            return (
                              <span
                                key={st.id}
                                className={`badge ${
                                  isTemp ? "badge-brass" : "badge-info"
                                } cal-roster-chip${
                                  isSwitchingThis
                                    ? " cal-roster-chip-active"
                                    : ""
                                }`}
                                title={tooltip}
                              >
                                <Link
                                  href={`/students/${st.id}`}
                                  className="cal-student-link"
                                >
                                  {st.name}
                                  {suffix}
                                </Link>
                                <button
                                  type="button"
                                  className="cal-roster-chip-btn"
                                  disabled={rosterBusy}
                                  aria-label={`Switch ${st.name} to another class`}
                                  title="Switch to another class (this date)"
                                  onClick={() => openSwitchStudentPanel(st)}
                                >
                                  ⇄
                                </button>
                                <button
                                  type="button"
                                  className="cal-roster-chip-btn cal-roster-chip-btn-danger"
                                  disabled={rosterBusy}
                                  aria-label={`Remove ${st.name} from this date`}
                                  title={
                                    isMultiDay
                                      ? "Remove from this date only"
                                      : "Remove for this date"
                                  }
                                  onClick={() =>
                                    void handleCalendarRosterRemove(
                                      selectedEvent,
                                      st
                                    )
                                  }
                                >
                                  ×
                                </button>
                              </span>
                            );
                          }

                          return (
                            <Link
                              key={st.id}
                              href={`/students/${st.id}`}
                              className={`badge ${
                                isTemp ? "badge-brass" : "badge-info"
                              } cal-student-link`}
                              title={tooltip}
                            >
                              {st.name}
                              {suffix}
                            </Link>
                          );
                        })}
                      </div>
                    ) : (
                      <span
                        className="sub-text"
                        style={{ marginTop: 6, display: "block" }}
                      >
                        No students scheduled for this class yet.
                      </span>
                    )}

                    {canEditSelectedRoster && switchingStudent && (
                      <form
                        className="cal-roster-inline-panel"
                        onSubmit={handleCalendarRosterSwitch}
                      >
                        <div className="cal-roster-inline-header">
                          <strong>
                            Switch {switchingStudent.name} ({selectedEventDateLabel})
                          </strong>
                          <div className="cal-roster-mode-toggle">
                            <button
                              type="button"
                              className={`btn btn-xs ${
                                switchTargetMode === "week"
                                  ? "btn-primary"
                                  : "btn-ghost"
                              }`}
                              disabled={
                                rosterBusy || weekSwitchTargets.length === 0
                              }
                              onClick={() => {
                                setSwitchTargetMode("week");
                                if (
                                  !weekSwitchTargets.some(
                                    (ev) => ev.key === switchTargetEventKey
                                  ) &&
                                  weekSwitchTargets[0]
                                ) {
                                  setSwitchTargetEventKey(
                                    weekSwitchTargets[0].key
                                  );
                                }
                              }}
                            >
                              This week&apos;s classes
                            </button>
                            <button
                              type="button"
                              className={`btn btn-xs ${
                                switchTargetMode === "custom"
                                  ? "btn-primary"
                                  : "btn-ghost"
                              }`}
                              disabled={rosterBusy}
                              onClick={() => setSwitchTargetMode("custom")}
                            >
                              Different week / date…
                            </button>
                          </div>
                        </div>

                        {switchTargetMode === "week" ? (
                          weekSwitchTargets.length > 0 ? (
                            <select
                              className="select select-sm"
                              aria-label="Target class in current week"
                              value={switchTargetEventKey}
                              disabled={rosterBusy}
                              onChange={(e) =>
                                setSwitchTargetEventKey(e.target.value)
                              }
                            >
                              {weekSwitchTargets.map((ev) => (
                                <option key={ev.key} value={ev.key}>
                                  {formatIsoDateWithWeekday(ev.date)},{" "}
                                  {formatTime12h(ev.startTime)} · {ev.title}
                                  {ev.capacity !== null &&
                                  ev.enrolledCount !== null
                                    ? ` (${ev.enrolledCount}/${ev.capacity})`
                                    : ""}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span className="sub-text">
                              No other eligible classes in this week.
                            </span>
                          )
                        ) : (
                          <div className="cal-roster-custom-switch-grid">
                            <select
                              className="select select-sm"
                              aria-label="Target class"
                              value={switchCustomClassId}
                              disabled={rosterBusy}
                              onChange={(e) => {
                                const nextId = e.target.value;
                                setSwitchCustomClassId(nextId);
                                const parsed = Number(nextId);
                                if (Number.isInteger(parsed) && parsed > 0) {
                                  setSwitchCustomDate(
                                    findSuggestedDateForClass(
                                      parsed,
                                      selectedEvent.date
                                    )
                                  );
                                }
                              }}
                            >
                              <option value="">Select class…</option>
                              {classes.map((cls) => (
                                <option key={cls.id} value={String(cls.id)}>
                                  {cls.name} ({cls.location})
                                </option>
                              ))}
                            </select>
                            <input
                              type="date"
                              className="input input-sm tabular"
                              aria-label="Target date"
                              required
                              disabled={rosterBusy}
                              value={switchCustomDate}
                              onChange={(e) =>
                                setSwitchCustomDate(e.target.value)
                              }
                            />
                          </div>
                        )}

                        <div className="cal-roster-inline-actions">
                          <span className="form-hint" style={{ margin: 0 }}>
                            Applies to this date only; permanent roster stays
                            unchanged.
                          </span>
                          <div style={{ display: "flex", gap: 6 }}>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={rosterBusy}
                              onClick={() => setSwitchingStudent(null)}
                            >
                              Cancel
                            </button>
                            <button
                              type="submit"
                              className="btn btn-primary btn-sm"
                              disabled={
                                rosterBusy ||
                                (switchTargetMode === "week"
                                  ? !switchTargetEventKey
                                  : !switchCustomClassId || !switchCustomDate)
                              }
                            >
                              {rosterBusy ? "Saving…" : "Confirm Switch"}
                            </button>
                          </div>
                        </div>
                      </form>
                    )}

                    {canEditSelectedRoster && (
                      <>
                        <form
                          className="cal-roster-add-row"
                          onSubmit={(e) => {
                            e.preventDefault();
                            if (!resolvedAddStudent) return;
                            void handleCalendarRosterAdd(
                              selectedEvent,
                              resolvedAddStudent.id,
                              resolvedAddStudent.name
                            );
                          }}
                        >
                          <div
                            ref={rosterAddComboRef}
                            className="cal-roster-combobox"
                          >
                            <input
                              ref={rosterAddInputRef}
                              type="text"
                              role="combobox"
                              aria-autocomplete="list"
                              aria-expanded={rosterAddOpen}
                              aria-controls="cal-roster-add-listbox"
                              aria-activedescendant={activeRosterAddOptionId}
                              aria-label={`Add student for ${selectedEventDateLabel}`}
                              autoComplete="off"
                              className="input input-sm cal-roster-combobox-input"
                              placeholder={`Type to add student for ${selectedEventDateLabel}…`}
                              value={rosterAddQuery}
                              disabled={rosterBusy}
                              onFocus={() => {
                                setRosterAddOpen(true);
                                setRosterAddHighlightIdx(0);
                              }}
                              onChange={(e) => {
                                setRosterAddQuery(e.target.value);
                                setRosterAddStudentId("");
                                setRosterAddOpen(true);
                                setRosterAddHighlightIdx(0);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "ArrowDown") {
                                  e.preventDefault();
                                  if (!rosterAddOpen) {
                                    setRosterAddOpen(true);
                                    setRosterAddHighlightIdx(0);
                                  } else if (
                                    filteredRosterAddItems.length > 0
                                  ) {
                                    setRosterAddHighlightIdx(
                                      (clampedRosterAddHighlightIdx + 1) %
                                        filteredRosterAddItems.length
                                    );
                                  }
                                } else if (e.key === "ArrowUp") {
                                  e.preventDefault();
                                  if (!rosterAddOpen) {
                                    setRosterAddOpen(true);
                                    setRosterAddHighlightIdx(
                                      Math.max(
                                        0,
                                        filteredRosterAddItems.length - 1
                                      )
                                    );
                                  } else if (
                                    filteredRosterAddItems.length > 0
                                  ) {
                                    setRosterAddHighlightIdx(
                                      (clampedRosterAddHighlightIdx -
                                        1 +
                                        filteredRosterAddItems.length) %
                                        filteredRosterAddItems.length
                                    );
                                  }
                                } else if (e.key === "Escape") {
                                  if (rosterAddOpen) {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setRosterAddOpen(false);
                                  }
                                } else if (e.key === "Enter") {
                                  if (
                                    rosterAddOpen &&
                                    filteredRosterAddItems.length > 0 &&
                                    !resolvedAddStudent
                                  ) {
                                    e.preventDefault();
                                    handleSelectRosterAddStudent(
                                      filteredRosterAddItems[
                                        clampedRosterAddHighlightIdx
                                      ].student
                                    );
                                  }
                                }
                              }}
                            />
                            {rosterAddQuery ? (
                              <button
                                type="button"
                                className="cal-roster-combobox-toggle"
                                aria-label="Clear student search"
                                disabled={rosterBusy}
                                onMouseDown={handleClearRosterAddSearch}
                              >
                                ×
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="cal-roster-combobox-toggle"
                                aria-label={
                                  rosterAddOpen
                                    ? "Hide student list"
                                    : "Show student list"
                                }
                                disabled={rosterBusy}
                                tabIndex={-1}
                                onMouseDown={handleToggleRosterAddMenu}
                              >
                                ▾
                              </button>
                            )}
                            {rosterAddOpen && !rosterBusy && (
                              <div
                                id="cal-roster-add-listbox"
                                role="listbox"
                                className="cal-roster-combobox-menu"
                              >
                                {totalRosterAddCandidates === 0 ? (
                                  <div className="cal-roster-combobox-empty">
                                    All active students are already scheduled.
                                  </div>
                                ) : filteredRosterAddItems.length === 0 ? (
                                  <div className="cal-roster-combobox-empty">
                                    No matching students.
                                  </div>
                                ) : (
                                  <>
                                    {filteredRosterAddAway.length > 0 && (
                                      <>
                                        <div className="cal-roster-combobox-group-label">
                                          Temporarily away (restore)
                                        </div>
                                        {filteredRosterAddAway.map(
                                          (item, idx) => (
                                            <button
                                              key={item.student.id}
                                              id={`cal-roster-opt-${item.student.id}`}
                                              type="button"
                                              role="option"
                                              aria-selected={
                                                String(item.student.id) ===
                                                rosterAddStudentId
                                              }
                                              className={`cal-roster-combobox-option${
                                                idx ===
                                                clampedRosterAddHighlightIdx
                                                  ? " cal-roster-combobox-option-active"
                                                  : ""
                                              }`}
                                              onMouseEnter={() =>
                                                setRosterAddHighlightIdx(idx)
                                              }
                                              onMouseDown={(e) => {
                                                e.preventDefault();
                                                handleSelectRosterAddStudent(
                                                  item.student
                                                );
                                              }}
                                            >
                                              <span>{item.student.name}</span>
                                              <span className="cal-roster-combobox-tag">
                                                away · restore
                                              </span>
                                            </button>
                                          )
                                        )}
                                      </>
                                    )}
                                    {filteredRosterAddOther.length > 0 && (
                                      <>
                                        {filteredRosterAddAway.length > 0 && (
                                          <div className="cal-roster-combobox-group-label">
                                            Active students
                                          </div>
                                        )}
                                        {filteredRosterAddOther.map(
                                          (item, idx) => {
                                            const flatIdx =
                                              filteredRosterAddAway.length +
                                              idx;
                                            return (
                                              <button
                                                key={item.student.id}
                                                id={`cal-roster-opt-${item.student.id}`}
                                                type="button"
                                                role="option"
                                                aria-selected={
                                                  String(item.student.id) ===
                                                  rosterAddStudentId
                                                }
                                                className={`cal-roster-combobox-option${
                                                  flatIdx ===
                                                  clampedRosterAddHighlightIdx
                                                    ? " cal-roster-combobox-option-active"
                                                    : ""
                                                }`}
                                                onMouseEnter={() =>
                                                  setRosterAddHighlightIdx(
                                                    flatIdx
                                                  )
                                                }
                                                onMouseDown={(e) => {
                                                  e.preventDefault();
                                                  handleSelectRosterAddStudent(
                                                    item.student
                                                  );
                                                }}
                                              >
                                                <span>{item.student.name}</span>
                                              </button>
                                            );
                                          }
                                        )}
                                      </>
                                    )}
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                          <button
                            type="submit"
                            className="btn btn-secondary btn-sm"
                            disabled={rosterBusy || !resolvedAddStudent}
                          >
                            {rosterBusy ? "…" : "+ Add"}
                          </button>
                        </form>
                        {isSelectedEventAtCapacity && (
                          <div className="form-hint" style={{ marginTop: 4 }}>
                            At capacity ({selectedScheduledStudents.length}/
                            {selectedEvent.capacity}) — adding creates a makeup
                            spot for this date.
                          </div>
                        )}
                      </>
                    )}

                    {selectedEvent.awayStudents.length > 0 && (
                      <>
                        <div
                          className="sub-text"
                          style={{ marginTop: 10, fontSize: "0.78rem" }}
                        >
                          Temporarily away:
                        </div>
                        <div className="chips" style={{ marginTop: 4 }}>
                          {selectedEvent.awayStudents.map((st) => {
                            const label =
                              st.kind === "switch" && st.targetClassName
                                ? `${st.name} → ${st.targetClassName}`
                                : st.kind === "pause" &&
                                    st.overrideNote?.startsWith("Switched to ")
                                  ? `${st.name} · ${st.overrideNote}`
                                  : `${st.name} (paused)`;
                            const awayTooltipParts: string[] = [];
                            if (st.overrideNote) {
                              awayTooltipParts.push(st.overrideNote);
                            }
                            if (
                              st.overrideStartDate &&
                              st.overrideEndDate &&
                              st.overrideStartDate !== st.overrideEndDate
                            ) {
                              awayTooltipParts.push(
                                `Away range: ${formatIsoDateShort(st.overrideStartDate)} – ${formatIsoDateShort(st.overrideEndDate)}`
                              );
                            }
                            const awayTooltip =
                              awayTooltipParts.length > 0
                                ? awayTooltipParts.join(" · ")
                                : undefined;

                            if (canEditSelectedRoster) {
                              return (
                                <span
                                  key={`away-${st.id}-${st.overrideId}`}
                                  className="badge badge-neutral cal-roster-chip"
                                  title={awayTooltip}
                                >
                                  <Link
                                    href={`/students/${st.id}`}
                                    className="cal-student-link"
                                  >
                                    {label}
                                  </Link>
                                  <button
                                    type="button"
                                    className="cal-roster-chip-btn"
                                    disabled={rosterBusy}
                                    aria-label={`Restore ${st.name} to this date`}
                                    title="Restore to this class for this date"
                                    onClick={() =>
                                      void handleCalendarRosterAdd(
                                        selectedEvent,
                                        st.id,
                                        st.name
                                      )
                                    }
                                  >
                                    ↩
                                  </button>
                                </span>
                              );
                            }

                            return (
                              <Link
                                key={`away-${st.id}-${st.overrideId}`}
                                href={`/students/${st.id}`}
                                className="badge badge-neutral cal-student-link"
                                title={awayTooltip}
                              >
                                {label}
                              </Link>
                            );
                          })}
                        </div>
                      </>
                    )}
                  </div>
              )}

              {!selectedEvent.loggedSession && selectedEvent.movedFromLabel && (
                <p className="sub-text">
                  Moved from <strong>{selectedEvent.movedFromLabel}</strong>.
                  The original slot is automatically shown as open.
                </p>
              )}
              {!selectedEvent.loggedSession && selectedEvent.note && (
                <p className="sub-text">Note: {selectedEvent.note}</p>
              )}

              {eventMode === "details" && (
                <div className="cal-modal-actions">
                  {selectedEvent.loggedSession ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={!dbReady}
                        onClick={() => openLogSessionModal(selectedEvent)}
                      >
                        Edit Logged Session
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={!dbReady || deletingLogSession}
                        onClick={() =>
                          void handleDeleteLoggedSession(selectedEvent)
                        }
                      >
                        {deletingLogSession ? "Removing…" : "Unlog Session"}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={!dbReady}
                      onClick={() => openLogSessionModal(selectedEvent)}
                    >
                      Log Session
                    </button>
                  )}

                  {!selectedEvent.loggedSession &&
                    (selectedEvent.source === "permanent" ||
                      selectedEvent.source === "rescheduled") && (
                      <>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => setEventMode("move")}
                        >
                          {selectedEvent.source === "rescheduled"
                            ? "Change Move Time"
                            : "Temp Move (1–12 wks)"}
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => setEventMode("cancel")}
                        >
                          Cancel Occurrence
                        </button>
                      </>
                    )}

                  {!selectedEvent.loggedSession &&
                    selectedEvent.source === "rescheduled" &&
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

                  {!selectedEvent.loggedSession &&
                    selectedEvent.source === "irregular" &&
                    selectedEvent.overrideId !== null && (
                      <>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => openIrregularModal({ ev: selectedEvent })}
                        >
                          Edit Session
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={submitting}
                          onClick={() =>
                            handleDeleteScheduleOverride(
                              selectedEvent.overrideId!,
                              "single",
                              "Deleted session"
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
                                `Deleted all ${selectedEvent.seriesCount} sessions`
                              )
                            }
                          >
                            Delete All {selectedEvent.seriesCount} Weeks
                          </button>
                        )}
                      </>
                    )}

                  {!selectedEvent.loggedSession &&
                    selectedEvent.source === "permanent" &&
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
                        Duration *
                      </label>
                      <select
                        id="move-dur"
                        className="select tabular"
                        value={moveDuration}
                        onChange={(e) => setMoveDuration(e.target.value)}
                      >
                        {ALLOWED_DURATIONS.map((mins) => (
                          <option key={mins} value={String(mins)}>
                            {mins} min
                          </option>
                        ))}
                      </select>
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

      {/* Inline Log / Edit Session Modal */}
      {logModalEvent && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="log-session-modal-title"
          onClick={() => setLogModalEvent(null)}
        >
          <div
            className="modal-panel"
            style={{ maxWidth: 600 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <h2 id="log-session-modal-title" className="modal-title">
                  {logModalEvent.loggedSession
                    ? "Edit Logged Session"
                    : "Log Session"}
                </h2>
                <div className="sub-text">{logModalEvent.title}</div>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setLogModalEvent(null)}
              >
                Close
              </button>
            </div>
            <form
              className="modal-body section-stack"
              onSubmit={handleSubmitLogSession}
            >
              {logModalError && (
                <div
                  className="banner banner-err"
                  role="alert"
                  style={{ marginBottom: 0 }}
                >
                  <span>{logModalError}</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setLogModalError(null)}
                  >
                    Dismiss
                  </button>
                </div>
              )}

              {logModalEvent.loggedSession ? (
                <div className="form-field">
                  <label htmlFor="cal-log-dt" className="form-label">
                    Date &amp; Time ({calendar.timezoneAbbr}) *
                  </label>
                  <input
                    id="cal-log-dt"
                    type="datetime-local"
                    required
                    className="input tabular"
                    value={logDateTime}
                    onChange={(e) => setLogDateTime(e.target.value)}
                  />
                </div>
              ) : (
                <div className="cal-log-time-box">
                  <div className="cal-log-time-main tabular">
                    <strong>
                      {formatIsoDateWithWeekday(logModalEvent.date)}
                    </strong>{" "}
                    ·{" "}
                    {formatStartWithDuration(
                      logModalEvent.startTime,
                      logDuration
                    )}{" "}
                    ({calendar.timezoneAbbr})
                  </div>
                  <div className="cal-log-time-sub">
                    Saved with original calendar date &amp; time (Pacific)
                  </div>
                </div>
              )}

              <div className="chips">
                <span className="badge badge-neutral tabular">
                  {logStudentIds.length} attended · {logDuration} min ·{" "}
                  {formatCurrency(logPreviewRate)}/student
                  {logValidOverride !== null ? " (custom)" : " (auto)"}
                </span>
                {logStudentIds.length > 0 && (
                  <span className="badge badge-green tabular">
                    Total:{" "}
                    {formatCurrency(logPreviewRate * logStudentIds.length)}
                  </span>
                )}
              </div>

              <div className="form-grid-2">
                <div className="form-field">
                  <span className="form-label">Duration</span>
                  <div
                    role="group"
                    aria-label="Session duration"
                    style={{ display: "flex", gap: 8, flexWrap: "wrap" }}
                  >
                    {ALLOWED_DURATIONS.map((mins) => (
                      <button
                        key={mins}
                        type="button"
                        className={`btn btn-sm tabular${
                          logDuration === mins ? " btn-primary" : " btn-secondary"
                        }`}
                        aria-pressed={logDuration === mins}
                        onClick={() => setLogDuration(mins)}
                      >
                        {mins} min
                      </button>
                    ))}
                  </div>
                </div>

                <div className="form-field">
                  <label htmlFor="cal-log-rate" className="form-label">
                    Rate Override ($/student)
                  </label>
                  <input
                    id="cal-log-rate"
                    type="number"
                    step="0.01"
                    min="0"
                    className="input tabular"
                    placeholder={
                      logAutoRate > 0
                        ? `Auto (${formatCurrency(logAutoRate)})`
                        : "Auto"
                    }
                    value={logPriceOverride}
                    onChange={(e) => setLogPriceOverride(e.target.value)}
                  />
                  <span className="form-hint">
                    Leave blank for auto rate — 60m: 1→$80, 2→$45, 3→$40, 4–5→$35,
                    6+→$30 · 30m: 1→$45, 2→$35, 3–4→$30, 5+→$25.
                  </span>
                </div>

                <div className="form-field form-field-full">
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    <span className="form-label">Attendees</span>
                    <div style={{ display: "flex", gap: 6 }}>
                      {!logModalEvent.loggedSession &&
                        (logModalEvent.classId !== null ||
                          logModalEvent.studentId !== null) && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={selectEnrolledForLogEvent}
                          >
                            Select enrolled
                          </button>
                        )}
                      {logStudentIds.length > 0 && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => setLogStudentIds([])}
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>
                  {orderedLogStudents.length === 0 ? (
                    <p className="form-hint">No students on roster yet.</p>
                  ) : (
                    <div className="checkbox-grid">
                      {orderedLogStudents.map((st) => {
                        const checked = logStudentIds.includes(st.id);
                        return (
                          <label
                            key={st.id}
                            className={`checkbox-pill${
                              checked ? " checkbox-pill-active" : ""
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleLogStudent(st.id)}
                            />
                            <span>
                              {st.name}
                              {!st.isActive ? " (inactive)" : ""}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <div
                className="form-actions"
                style={{ justifyContent: "space-between" }}
              >
                <div>
                  {logModalEvent.loggedSession && (
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      disabled={submitting || deletingLogSession}
                      onClick={() =>
                        void handleDeleteLoggedSession(logModalEvent)
                      }
                    >
                      {deletingLogSession ? "Removing…" : "Delete / Unlog"}
                    </button>
                  )}
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setLogModalEvent(null)}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={!dbReady || submitting || deletingLogSession}
                  >
                    {submitting
                      ? "Saving…"
                      : logModalEvent.loggedSession
                        ? "Save Changes"
                        : "Log Session"}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Pre-schedule / Edit Session Modal */}
      {irregularOpen && (
        <div
          className="modal-backdrop"
          onClick={() => setIrregularOpen(false)}
        >
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">
                {editingIrregularId !== null
                  ? "Edit Session"
                  : "Add Session"}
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
                    {students
                      .filter(
                        (st) => st.isActive || String(st.id) === irregStudentId
                      )
                      .map((st) => (
                        <option key={st.id} value={String(st.id)}>
                          {st.name}
                          {!st.isActive ? " (inactive)" : ""}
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
                        setIrregDuration(String(snapToAllowedDuration(cls.duration)));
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
                    Duration *
                  </label>
                  <select
                    id="irreg-dur"
                    className="select tabular"
                    value={irregDuration}
                    onChange={(e) => setIrregDuration(e.target.value)}
                  >
                    {ALLOWED_DURATIONS.map((mins) => (
                      <option key={mins} value={String(mins)}>
                        {mins} min
                      </option>
                    ))}
                  </select>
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
                      : "Add Session"}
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
                    Duration *
                  </label>
                  <select
                    id="c-dur"
                    className="select tabular"
                    value={classForm.duration}
                    onChange={(e) =>
                      setClassForm((prev) => ({
                        ...prev,
                        duration: e.target.value,
                      }))
                    }
                  >
                    {ALLOWED_DURATIONS.map((mins) => (
                      <option key={mins} value={String(mins)}>
                        {mins} min
                      </option>
                    ))}
                  </select>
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

      {/* Cancel All Classes on a Day Modal */}
      {cancelDayOpen &&
        (() => {
          const selectedDayData =
            calendar.days.find((d) => d.date === cancelDayDate) ?? null;
          const previewCancellable = selectedDayData
            ? selectedDayData.events.filter((ev) => ev.loggedSession === null)
            : [];
          const previewLogged = selectedDayData
            ? selectedDayData.events.filter((ev) => ev.loggedSession !== null)
            : [];
          const previewCancelled = selectedDayData
            ? selectedDayData.ghostEvents.filter((g) => g.kind === "cancelled")
            : [];
          const submitDisabled =
            !dbReady ||
            submitting ||
            !cancelDayDate ||
            (selectedDayData !== null &&
              previewCancellable.length === 0 &&
              !cancelDayBlockAvail);

          return (
            <div
              className="modal-backdrop"
              role="dialog"
              aria-modal="true"
              aria-labelledby="cancel-day-modal-title"
              onClick={() => setCancelDayOpen(false)}
            >
              <div
                className="modal-panel"
                style={{ maxWidth: 500 }}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="modal-header">
                  <div>
                    <h2 id="cancel-day-modal-title" className="modal-title">
                      Cancel All Classes on a Day
                    </h2>
                    <div className="sub-text">
                      Cancel every unlogged class on the selected date in one step.
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setCancelDayOpen(false)}
                  >
                    Close
                  </button>
                </div>
                <div className="modal-body section-stack">
                  <form
                    onSubmit={handleSubmitCancelDay}
                    className="section-stack"
                  >
                    <div className="form-field">
                      <label htmlFor="cancel-day-date" className="form-label">
                        Date ({calendar.timezoneAbbr}) *
                      </label>
                      <input
                        id="cancel-day-date"
                        type="date"
                        required
                        className="input tabular"
                        value={cancelDayDate}
                        onChange={(e) => setCancelDayDate(e.target.value)}
                      />
                    </div>

                    {selectedDayData ? (
                      <div className="cal-cancel-day-preview">
                        <div className="week-unscheduled-label">
                          {formatIsoDateWithWeekday(cancelDayDate)} ·{" "}
                          {previewCancellable.length} unlogged class
                          {previewCancellable.length === 1 ? "" : "es"}
                        </div>
                        {previewCancellable.length === 0 ? (
                          <p className="sub-text" style={{ margin: 0 }}>
                            No unlogged classes scheduled on this day.
                          </p>
                        ) : (
                          <div className="cal-cancel-day-list">
                            {previewCancellable.map((ev) => (
                              <div key={ev.key} className="cal-cancel-day-item">
                                <span className="tabular sub-text">
                                  {formatTime12h(ev.startTime)}
                                </span>
                                <strong>{ev.title}</strong>
                                {ev.source === "irregular" && (
                                  <span className="badge badge-neutral">
                                    irregular
                                  </span>
                                )}
                                {ev.source === "rescheduled" && (
                                  <span className="badge badge-brass">
                                    moved
                                  </span>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                        {previewLogged.length > 0 && (
                          <p
                            className="form-hint"
                            style={{ margin: "6px 0 0" }}
                          >
                            {previewLogged.length} already-logged session
                            {previewLogged.length === 1 ? "" : "s"} will be
                            kept untouched.
                          </p>
                        )}
                      </div>
                    ) : (
                      <p className="form-hint" style={{ margin: 0 }}>
                        All unlogged classes scheduled on{" "}
                        <strong>
                          {formatIsoDateWithWeekday(cancelDayDate)}
                        </strong>{" "}
                        will be cancelled (already-logged sessions will be
                        kept).
                      </p>
                    )}

                    <div className="form-field">
                      <label htmlFor="cancel-day-note" className="form-label">
                        Note (optional)
                      </label>
                      <input
                        id="cancel-day-note"
                        type="text"
                        className="input"
                        placeholder="e.g. Holiday, travel, sick day"
                        value={cancelDayNote}
                        onChange={(e) => setCancelDayNote(e.target.value)}
                      />
                    </div>

                    <label className="cal-cancel-day-checkbox">
                      <input
                        type="checkbox"
                        checked={cancelDayBlockAvail}
                        onChange={(e) =>
                          setCancelDayBlockAvail(e.target.checked)
                        }
                      />
                      <span>
                        Also mark this entire day unavailable (blocks open
                        coaching hours)
                      </span>
                    </label>

                    <div className="form-actions">
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => setCancelDayOpen(false)}
                      >
                        Close
                      </button>
                      <button
                        type="submit"
                        className="btn btn-danger"
                        disabled={submitDisabled}
                      >
                        {submitting
                          ? "Cancelling…"
                          : selectedDayData
                            ? previewCancellable.length > 0
                              ? `Cancel All ${previewCancellable.length} Class${previewCancellable.length === 1 ? "" : "es"}`
                              : "Block Day Unavailable"
                            : "Cancel Day's Classes"}
                      </button>
                    </div>
                  </form>

                  {previewCancelled.length > 0 && (
                    <div className="cal-ex-list-wrap">
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          flexWrap: "wrap",
                          marginBottom: 8,
                        }}
                      >
                        <div className="week-unscheduled-label" style={{ margin: 0 }}>
                          Cancelled on {formatIsoDateShort(cancelDayDate)} (
                          {previewCancelled.length})
                        </div>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={submitting}
                          onClick={() =>
                            void handleRestoreCancelledDay(cancelDayDate)
                          }
                        >
                          Restore All {previewCancelled.length} Cancelled
                        </button>
                      </div>
                      <div className="cal-cancel-day-list">
                        {previewCancelled.map((g) => (
                          <div key={g.key} className="cal-cancel-day-item">
                            <span className="tabular sub-text">
                              {formatTime12h(g.startTime)}
                            </span>
                            <span style={{ textDecoration: "line-through" }}>
                              {g.className}
                            </span>
                            {g.note && (
                              <span className="sub-text">· {g.note}</span>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })()}
    </div>
  );
}
