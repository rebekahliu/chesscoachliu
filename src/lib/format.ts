import { PACIFIC_TIMEZONE } from "./pacific-time";
import type { StudentGender } from "./types";

export type RatingRecencyTier = "fresh" | "recent" | "older";

export function formatCurrency(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

export function formatDateOnly(isoDate: string | null): string {
  if (!isoDate) return "—";
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  const year = Number(parts[0]);
  const month = Number(parts[1]) - 1;
  const day = Number(parts[2]);
  const date = new Date(year, month, day);
  if (Number.isNaN(date.getTime())) return isoDate;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

export function formatDateTime(isoDateTime: string | null): string {
  if (!isoDateTime) return "—";
  const date = new Date(isoDateTime);
  if (Number.isNaN(date.getTime())) return isoDateTime;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: PACIFIC_TIMEZONE,
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function formatShortDate(isoDateTime: string | null): string {
  if (!isoDateTime) return "—";
  const date = new Date(isoDateTime);
  if (Number.isNaN(date.getTime())) return isoDateTime;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

export function computeAge(birthday: string | null): number | null {
  if (!birthday) return null;
  const parts = birthday.split("-");
  if (parts.length !== 3) return null;
  const birthYear = Number(parts[0]);
  const birthMonth = Number(parts[1]) - 1;
  const birthDay = Number(parts[2]);
  if (
    Number.isNaN(birthYear) ||
    Number.isNaN(birthMonth) ||
    Number.isNaN(birthDay)
  ) {
    return null;
  }
  const today = new Date();
  let age = today.getFullYear() - birthYear;
  const monthDiff = today.getMonth() - birthMonth;
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birthDay)) {
    age--;
  }
  return age >= 0 && age < 130 ? age : null;
}

export function toLocalDateTimeInputValue(iso?: string): string {
  const date = iso ? new Date(iso) : new Date();
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate()
  )}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function localDateTimeInputToIso(value: string): string {
  const date = new Date(value);
  return date.toISOString();
}

const WEEKDAY_SHORT_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function weekdayOrder(dayOfWeek: number): number {
  return dayOfWeek;
}

export function weekdayShort(dayOfWeek: number): string {
  return WEEKDAY_SHORT_NAMES[dayOfWeek] ?? "";
}

export function timeToMinutes(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  if (Number.isNaN(h) || Number.isNaN(m)) return 0;
  return h * 60 + m;
}

export function minutesToHHMM(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(1440, Math.round(totalMinutes)));
  if (clamped === 1440) return "24:00";
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function formatDurationShort(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function minutesTo12hParts(totalMinutes: number): {
  label: string;
  period: "AM" | "PM";
} {
  const wrapped = ((totalMinutes % 1440) + 1440) % 1440;
  const h24 = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  const period: "AM" | "PM" = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const minStr = String(m).padStart(2, "0");
  return { label: `${h12}:${minStr}`, period };
}

export function formatTime12h(hhmm: string): string {
  const { label, period } = minutesTo12hParts(timeToMinutes(hhmm));
  return `${label} ${period}`;
}

export function formatTimeRange(
  startTime: string,
  durationMinutes: number
): string {
  const startMin = timeToMinutes(startTime);
  const endMin = startMin + durationMinutes;
  const start = minutesTo12hParts(startMin);
  const end = minutesTo12hParts(endMin);
  if (start.period === end.period) {
    return `${start.label} – ${end.label} ${end.period}`;
  }
  return `${start.label} ${start.period} – ${end.label} ${end.period}`;
}

export function formatScheduleSlot(
  slot: { dayOfWeek: number; startTime: string },
  durationMinutes?: number
): string {
  const day = weekdayShort(slot.dayOfWeek);
  const time =
    durationMinutes !== undefined
      ? formatTimeRange(slot.startTime, durationMinutes)
      : formatTime12h(slot.startTime);
  return `${day} ${time}`;
}

export function formatClassSchedulesSummary(
  schedules: { dayOfWeek: number; startTime: string }[]
): string {
  if (schedules.length === 0) return "Flexible";
  const sorted = [...schedules].sort((a, b) => {
    const dayDiff = weekdayOrder(a.dayOfWeek) - weekdayOrder(b.dayOfWeek);
    if (dayDiff !== 0) return dayDiff;
    return a.startTime.localeCompare(b.startTime);
  });
  return sorted.map((s) => formatScheduleSlot(s)).join(", ");
}

export function formatProvisionalTag(
  isProvisional: boolean | null | undefined,
  provisionalGames: number | null | undefined
): string | null {
  if (!isProvisional) return null;
  if (typeof provisionalGames === "number") {
    return `P${provisionalGames}`;
  }
  return "P";
}

export function formatSupplementMonth(
  isoDate: string | null | undefined
): string | null {
  if (!isoDate) return null;
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  const year = Number(parts[0]);
  const month = Number(parts[1]) - 1;
  const day = Number(parts[2]);
  const date = new Date(year, month, day);
  if (Number.isNaN(date.getTime())) return isoDate;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    year: "numeric",
  }).format(date);
}

export function formatCompactSupplementMonth(
  isoDate: string | null | undefined
): string | null {
  if (!isoDate) return null;
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  const year = Number(parts[0]);
  const month = Number(parts[1]) - 1;
  const day = Number(parts[2]);
  const date = new Date(year, month, day);
  if (Number.isNaN(date.getTime())) return isoDate;
  const shortMonth = new Intl.DateTimeFormat("en-US", {
    month: "short",
  }).format(date);
  if (year !== new Date().getFullYear()) {
    return `${shortMonth} '${String(year).slice(-2)}`;
  }
  return shortMonth;
}

export function formatGenderLabel(
  gender: StudentGender | null | undefined
): string {
  if (gender === "female") return "Female";
  if (gender === "male") return "Male";
  return "—";
}

export function getGradeSortKey(
  grade: string | null | undefined
): string | null {
  if (!grade) return null;
  const norm = grade.trim().toLowerCase();
  if (!norm) return null;
  if (norm === "pre-k" || norm === "prek" || norm === "pre k") return "0000";
  if (norm === "tk" || norm === "transitional kindergarten") return "0001";
  if (norm === "k" || norm === "kindergarten") return "0002";
  const match = norm.match(
    /^(?:grade\s*)?(\d{1,2})(?:st|nd|rd|th)?(?:\s*grade)?$/
  );
  if (match) {
    return String(2 + Number(match[1])).padStart(4, "0");
  }
  if (norm === "college" || norm === "undergrad" || norm === "university") {
    return "0020";
  }
  if (norm === "adult" || norm === "grad" || norm === "graduated") {
    return "0021";
  }
  return `9999:${norm}`;
}

export function formatPacificDateTime(
  isoDateTime: string | null | undefined
): string {
  if (!isoDateTime) return "—";
  const date = new Date(isoDateTime);
  if (Number.isNaN(date.getTime())) return isoDateTime;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: PACIFIC_TIMEZONE,
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(date);
}

export function formatCompactRelativeAge(
  isoDateTime: string | null | undefined,
  nowMs: number
): string | null {
  if (!isoDateTime) return null;
  const ts = Date.parse(isoDateTime);
  if (Number.isNaN(ts)) return null;
  const diffMs = Math.max(0, nowMs - ts);
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) {
    return minutes < 1 ? "now" : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  if (days < 14) {
    return `${days}d`;
  }
  if (days < 60) {
    return `${Math.floor(days / 7)}w`;
  }
  if (days < 365) {
    return `${Math.floor(days / 30)}mo`;
  }
  return `${Math.floor(days / 365)}y`;
}

export function getRatingRecencyTier(
  isoDateTime: string | null | undefined,
  nowMs: number
): RatingRecencyTier | null {
  if (!isoDateTime) return null;
  const ts = Date.parse(isoDateTime);
  if (Number.isNaN(ts)) return null;
  const days = Math.max(0, nowMs - ts) / 86_400_000;
  if (days <= 7) return "fresh";
  if (days <= 30) return "recent";
  return "older";
}

export function getSyncFreshnessTier(
  isoDateTime: string | null | undefined,
  nowMs: number
): RatingRecencyTier | null {
  if (!isoDateTime) return null;
  const ts = Date.parse(isoDateTime);
  if (Number.isNaN(ts)) return null;
  const diffMs = Math.max(0, nowMs - ts);
  if (diffMs <= 36 * 3_600_000) return "fresh";
  if (diffMs <= 7 * 86_400_000) return "recent";
  return "older";
}

export function formatShortSyncError(errorMessage: string): string {
  const httpMatch = errorMessage.match(/HTTP\s+(\d{3})/i);
  if (httpMatch) return `HTTP ${httpMatch[1]}`;
  if (/invalid/i.test(errorMessage)) return "invalid ID";
  if (/timeout|aborted/i.test(errorMessage)) return "timeout";
  return "sync error";
}

export interface SyncPriorityStudentInput {
  id: number;
  isActive: boolean;
  uscfId: string | null;
  chessComId: string | null;
  uscfSyncedAt: Date | string | null;
  chessComSyncedAt: Date | string | null;
  uscfSyncError?: string | null;
  chessComSyncError?: string | null;
}

function parseSyncTimestampMs(value: Date | string | null): number | null {
  if (value === null) return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

export function getStudentLeastRecentSyncMs(
  student: SyncPriorityStudentInput
): number | null {
  const timestamps: number[] = [];

  if (student.uscfId?.trim()) {
    const ms = parseSyncTimestampMs(student.uscfSyncedAt);
    if (ms === null) return null;
    timestamps.push(ms);
  }

  if (student.isActive && student.chessComId?.trim()) {
    const ms = parseSyncTimestampMs(student.chessComSyncedAt);
    if (ms === null) return null;
    timestamps.push(ms);
  }

  if (timestamps.length === 0) return null;
  return Math.min(...timestamps);
}

export function compareStudentsForSync(
  a: SyncPriorityStudentInput,
  b: SyncPriorityStudentInput
): number {
  const aMs = getStudentLeastRecentSyncMs(a);
  const bMs = getStudentLeastRecentSyncMs(b);
  if (aMs === null && bMs !== null) return -1;
  if (aMs !== null && bMs === null) return 1;
  if (aMs !== null && bMs !== null && aMs !== bMs) {
    return aMs - bMs;
  }

  const aHasErr =
    Boolean(a.uscfSyncError) || (a.isActive && Boolean(a.chessComSyncError));
  const bHasErr =
    Boolean(b.uscfSyncError) || (b.isActive && Boolean(b.chessComSyncError));
  if (aHasErr !== bHasErr) return aHasErr ? -1 : 1;

  return a.id - b.id;
}
