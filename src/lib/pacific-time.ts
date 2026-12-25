export const PACIFIC_TIMEZONE = "America/Los_Angeles";

const SHORT_DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const SHORT_MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function parseIsoDateParts(
  isoDate: string
): { year: number; month: number; day: number } | null {
  const match = isoDate.match(ISO_DATE_RE);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

export function isValidIsoDate(value: string | null | undefined): value is string {
  if (!value) return false;
  return parseIsoDateParts(value) !== null;
}

export function getTodayPacificDate(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: PACIFIC_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);

  const year = parts.find((p) => p.type === "year")?.value ?? "1970";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

export function getCurrentPacificTime(now: Date = new Date()): {
  date: string;
  minutesFromMidnight: number;
  hhmm: string;
} {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: PACIFIC_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);

  const year = parts.find((p) => p.type === "year")?.value ?? "1970";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  const rawHour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);

  return {
    date: `${year}-${month}-${day}`,
    minutesFromMidnight: hour * 60 + minute,
    hhmm: `${pad2(hour)}:${pad2(minute)}`,
  };
}

export function getDayOfWeekFromIsoDate(isoDate: string): number {
  const parts = parseIsoDateParts(isoDate);
  if (!parts) return 0;
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
}

export function addDaysToIsoDate(isoDate: string, days: number): string {
  const parts = parseIsoDateParts(isoDate);
  if (!parts) return isoDate;
  const dt = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(
    dt.getUTCDate()
  )}`;
}

/**
 * Returns the Sunday (YYYY-MM-DD) starting the Sunday–Saturday week
 * containing the given Pacific calendar date.
 */
export function getPacificWeekStart(isoDate: string): string {
  const dow = getDayOfWeekFromIsoDate(isoDate); // 0 = Sun .. 6 = Sat
  return addDaysToIsoDate(isoDate, -dow);
}

export function formatIsoDateShort(isoDate: string): string {
  const parts = parseIsoDateParts(isoDate);
  if (!parts) return isoDate;
  return `${SHORT_MONTH_NAMES[parts.month - 1]} ${parts.day}`;
}

export function formatIsoDateWithWeekday(isoDate: string): string {
  const parts = parseIsoDateParts(isoDate);
  if (!parts) return isoDate;
  const dow = getDayOfWeekFromIsoDate(isoDate);
  return `${SHORT_DAY_NAMES[dow]} ${SHORT_MONTH_NAMES[parts.month - 1]} ${parts.day}`;
}

export interface WeekDateItem {
  date: string;
  dayOfWeek: number;
  shortDay: string;
  dateLabel: string;
}

export function getWeekDates(weekStartIso: string): WeekDateItem[] {
  const normalizedStart = getPacificWeekStart(weekStartIso);
  const items: WeekDateItem[] = [];
  for (let i = 0; i < 7; i++) {
    const date = addDaysToIsoDate(normalizedStart, i);
    const dayOfWeek = getDayOfWeekFromIsoDate(date);
    items.push({
      date,
      dayOfWeek,
      shortDay: SHORT_DAY_NAMES[dayOfWeek],
      dateLabel: formatIsoDateShort(date),
    });
  }
  return items;
}

export function formatWeekRangeLabel(
  weekStartIso: string,
  weekEndIso: string
): string {
  const start = parseIsoDateParts(weekStartIso);
  const end = parseIsoDateParts(weekEndIso);
  if (!start || !end) return `${weekStartIso} – ${weekEndIso}`;

  const startMonth = SHORT_MONTH_NAMES[start.month - 1];
  const endMonth = SHORT_MONTH_NAMES[end.month - 1];
  if (start.year !== end.year) {
    return `${startMonth} ${start.day}, ${start.year} – ${endMonth} ${end.day}, ${end.year}`;
  }
  if (start.month !== end.month) {
    return `${startMonth} ${start.day} – ${endMonth} ${end.day}, ${end.year}`;
  }
  return `${startMonth} ${start.day} – ${end.day}, ${end.year}`;
}

function getZonePartsAtUtc(utcMs: number): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  tzName: string;
} {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: PACIFIC_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
  }).formatToParts(new Date(utcMs));

  const getNum = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);

  return {
    year: getNum("year"),
    month: getNum("month"),
    day: getNum("day"),
    hour: getNum("hour"),
    minute: getNum("minute"),
    second: getNum("second"),
    tzName: parts.find((p) => p.type === "timeZoneName")?.value ?? "PT",
  };
}

export function getPacificZoneAbbr(isoDate: string): string {
  const parts = parseIsoDateParts(isoDate);
  if (!parts) return "PT";
  const middayUtc = Date.UTC(parts.year, parts.month - 1, parts.day, 20, 0, 0);
  return getZonePartsAtUtc(middayUtc).tzName;
}

/**
 * Converts a wall-clock Pacific date (YYYY-MM-DD) and 24h time (HH:MM)
 * into an exact UTC ISO timestamp string (DST-aware for America/Los_Angeles).
 */
export function pacificDateTimeToIso(isoDate: string, hhmm: string): string {
  const dateParts = parseIsoDateParts(isoDate);
  const timeMatch = hhmm.match(HHMM_RE);
  if (!dateParts || !timeMatch) {
    throw new Error(`Invalid Pacific date/time: ${isoDate} ${hhmm}`);
  }

  const targetHour = Number(timeMatch[1]);
  const targetMinute = Number(timeMatch[2]);
  const targetAsUtc = Date.UTC(
    dateParts.year,
    dateParts.month - 1,
    dateParts.day,
    targetHour,
    targetMinute,
    0
  );

  // Two-pass fixed-point offset resolution handles PST/PDT transitions cleanly.
  let guessUtc = targetAsUtc + 8 * 60 * 60 * 1000;
  for (let i = 0; i < 3; i++) {
    const zp = getZonePartsAtUtc(guessUtc);
    const zoneWallAsUtc = Date.UTC(
      zp.year,
      zp.month - 1,
      zp.day,
      zp.hour,
      zp.minute,
      zp.second
    );
    const diffMs = targetAsUtc - zoneWallAsUtc;
    if (diffMs === 0) break;
    guessUtc += diffMs;
  }

  return new Date(guessUtc).toISOString();
}

export function pacificDateTimeToLocalInput(
  isoDate: string,
  hhmm: string
): string {
  return `${isoDate}T${hhmm}`;
}

export function isoToPacificParts(isoOrDate: string | Date): {
  date: string;
  hhmm: string;
  minutesFromMidnight: number;
} | null {
  const dateObj =
    typeof isoOrDate === "string" ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(dateObj.getTime())) return null;
  const parts = getCurrentPacificTime(dateObj);
  return {
    date: parts.date,
    hhmm: parts.hhmm,
    minutesFromMidnight: parts.minutesFromMidnight,
  };
}

export function isoToPacificDateTimeInput(isoOrDate?: string | Date): string {
  const parts = isoToPacificParts(isoOrDate ?? new Date());
  if (!parts) return "";
  return `${parts.date}T${parts.hhmm}`;
}

const LOCAL_INPUT_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/;

export function pacificLocalInputToIso(value: string): string {
  const trimmed = value.trim();
  const match = trimmed.match(LOCAL_INPUT_RE);
  if (match) {
    return pacificDateTimeToIso(match[1], match[2]);
  }
  return new Date(trimmed).toISOString();
}

export function isoDateDiffDays(fromIso: string, toIso: string): number {
  const a = parseIsoDateParts(fromIso);
  const b = parseIsoDateParts(toIso);
  if (!a || !b) return 0;
  const aUtc = Date.UTC(a.year, a.month - 1, a.day);
  const bUtc = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((bUtc - aUtc) / 86_400_000);
}
