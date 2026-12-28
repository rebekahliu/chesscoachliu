export const RATING_SOURCES = ["USCF", "USCF Official", "chess.com"] as const;
export type RatingSource = (typeof RATING_SOURCES)[number];

export const STUDENT_GENDERS = ["male", "female"] as const;
export type StudentGender = (typeof STUDENT_GENDERS)[number];

export const STUDENT_GRADE_SUGGESTIONS = [
  "Pre-K",
  "TK",
  "K",
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "10",
  "11",
  "12",
  "College",
  "Adult",
] as const;

export const CLASS_LOCATIONS = ["online", "in person"] as const;
export type ClassLocation = (typeof CLASS_LOCATIONS)[number];

export const ALLOWED_DURATIONS = [30, 60] as const;
export type AllowedDuration = (typeof ALLOWED_DURATIONS)[number];

export function snapToAllowedDuration(
  minutes: number | null | undefined
): AllowedDuration {
  if (
    minutes !== null &&
    minutes !== undefined &&
    Number.isFinite(minutes) &&
    minutes <= 45
  ) {
    return 30;
  }
  return 60;
}

export const CLASS_TYPE_SUGGESTIONS = [
  "general",
  "endgame",
  "middlegame",
  "opening",
  "tactics",
  "private",
] as const;

export const STANDING_TYPE_SUGGESTIONS = [
  "USCF top 100",
  "USCF women's top 100",
  "USCF under 10 top 100",
  "USCF under 12 top 100",
  "USCF girls top 100",
] as const;

export const PAYMENT_SOURCES = ["paypal", "zelle", "cash"] as const;
export type PaymentSource = (typeof PAYMENT_SOURCES)[number];

export const INCOMING_PAYMENT_SOURCES = ["paypal", "zelle"] as const;
export type IncomingPaymentSource = (typeof INCOMING_PAYMENT_SOURCES)[number];

export const INCOMING_PAYMENT_STATUSES = [
  "pending",
  "approved",
  "ignored",
] as const;
export type IncomingPaymentStatus = (typeof INCOMING_PAYMENT_STATUSES)[number];

export const INCOMING_PAYMENT_PARSE_STATUSES = [
  "parsed",
  "partial",
  "outgoing_warning",
] as const;
export type IncomingPaymentParseStatus =
  (typeof INCOMING_PAYMENT_PARSE_STATUSES)[number];

export interface HouseholdOptionDto {
  id: number;
  parentNames: string[];
  label: string;
  students: StudentOptionItem[];
}

export interface PossibleDuplicatePaymentDto {
  paymentId: number;
  householdId: number;
  householdLabel: string;
  payerName: string | null;
  amount: number;
  source: PaymentSource;
  datetime: string;
}

export interface IncomingPaymentDto {
  id: number;
  status: IncomingPaymentStatus;
  emailMessageId: string;
  transactionRef: string | null;
  parsedSource: IncomingPaymentSource | null;
  parseStatus: IncomingPaymentParseStatus;
  amount: number | null;
  paymentDatetime: string | null;
  payerName: string | null;
  payerEmail: string | null;
  memo: string | null;
  suggestedHouseholdId: number | null;
  matchedStudentIds: number[];
  matchReason: string | null;
  rawSubject: string | null;
  rawFrom: string | null;
  rawTo: string | null;
  rawText: string | null;
  emailReceivedAt: string;
  reviewedAt: string | null;
  createdAt: string;
  possibleDuplicate: PossibleDuplicatePaymentDto | null;
}

export interface HouseholdPayerDto {
  id: number;
  householdId: number;
  householdLabel: string;
  source: IncomingPaymentSource | null;
  payerNameNormalized: string | null;
  payerEmailNormalized: string | null;
  displayLabel: string;
  createdAt: string;
}

export interface ResendConfigStatusDto {
  configured: boolean;
  receivingAddress: string | null;
}

export interface ResendSyncResultDto {
  fetched: number;
  matchedAddress: number;
  inserted: number;
  duplicates: number;
  ignoredAddress: number;
  errors: number;
}

export const WEEKDAYS = [
  { value: 0, short: "Sun", label: "Sunday" },
  { value: 1, short: "Mon", label: "Monday" },
  { value: 2, short: "Tue", label: "Tuesday" },
  { value: 3, short: "Wed", label: "Wednesday" },
  { value: 4, short: "Thu", label: "Thursday" },
  { value: 5, short: "Fri", label: "Friday" },
  { value: 6, short: "Sat", label: "Saturday" },
] as const;

export const SCHEDULE_OVERRIDE_KINDS = [
  "reschedule",
  "cancel",
  "irregular",
] as const;
export type ScheduleOverrideKind = (typeof SCHEDULE_OVERRIDE_KINDS)[number];

export const AVAILABILITY_OVERRIDE_KINDS = [
  "available",
  "unavailable",
] as const;
export type AvailabilityOverrideKind =
  (typeof AVAILABILITY_OVERRIDE_KINDS)[number];

export const ENROLLMENT_OVERRIDE_KINDS = ["switch", "add", "pause"] as const;
export type EnrollmentOverrideKind = (typeof ENROLLMENT_OVERRIDE_KINDS)[number];

export interface EnrollmentOverrideDto {
  id: number;
  studentId: number;
  studentName?: string;
  kind: EnrollmentOverrideKind;
  classId: number | null;
  className: string | null;
  replacesClassId: number | null;
  replacesClassName: string | null;
  startDate: string;
  endDate: string;
  note: string | null;
  createdAt: string;
}

export type CalendarScheduledEnrollmentSource =
  | "regular"
  | "temp_add"
  | "temp_switch"
  | "irregular";

export interface CalendarScheduledStudentDto {
  id: number;
  name: string;
  enrollmentSource: CalendarScheduledEnrollmentSource;
  overrideId: number | null;
  replacedClassName: string | null;
  overrideNote?: string | null;
  overrideStartDate?: string | null;
  overrideEndDate?: string | null;
}

export interface CalendarAwayStudentDto {
  id: number;
  name: string;
  kind: "switch" | "pause";
  targetClassName: string | null;
  overrideId: number;
  overrideNote?: string | null;
  overrideStartDate?: string | null;
  overrideEndDate?: string | null;
}

export interface EnrollmentOverrideSnapshotDto {
  studentId: number;
  kind: EnrollmentOverrideKind;
  classId: number | null;
  replacesClassId: number | null;
  startDate: string;
  endDate: string;
  note: string | null;
}

export interface CalendarRosterUndoPayload {
  createdIds: number[];
  restoredRows: EnrollmentOverrideSnapshotDto[];
}

export interface ClassScheduleDto {
  id: number;
  dayOfWeek: number;
  startTime: string;
}

export type DatabaseHealthStatus =
  | "connected"
  | "needs_migration"
  | "unconfigured"
  | "error";

export interface DatabaseStatus {
  status: DatabaseHealthStatus;
  latencyMs?: number;
  postgresVersion?: string;
  schemaReady?: boolean;
  message?: string;
}

export interface HealthPayload {
  app: "ok";
  database: DatabaseStatus;
  timestamp: string;
}

export interface RefItem {
  id: number;
  name: string;
}

export interface StudentOptionItem extends RefItem {
  isActive: boolean;
}

export interface RatingDto {
  id: number;
  studentId: number;
  source: RatingSource;
  rating: number;
  supplementDate: string | null;
  isProvisional: boolean | null;
  provisionalGames: number | null;
  recordedAt: string;
}

export interface RatingSnapshotDto {
  rating: number;
  delta: number | null;
  isProvisional: boolean | null;
  provisionalGames: number | null;
  supplementDate: string | null;
  recordedAt: string;
}

export interface RatingSyncStudentResult {
  studentId: number;
  studentName: string;
  uscfId: string | null;
  chessComId: string | null;
  status: "updated" | "unchanged" | "partial" | "error";
  currentRating: number | null;
  officialRating: number | null;
  officialSupplementDate: string | null;
  upcomingOfficialRating: number | null;
  upcomingSupplementDate: string | null;
  chessComRapidRating: number | null;
  inserted: number;
  updated: number;
  standingsInserted?: number;
  standingsUpdated?: number;
  uscfError?: string;
  chessComError?: string;
  error?: string;
}

export interface StudentSyncLivePatch {
  studentId: number;
  uscfSyncedAt?: string | null;
  chessComSyncedAt?: string | null;
  uscfSyncError?: string | null;
  chessComSyncError?: string | null;
  uscfLastEventDate?: string | null;
  latestUscfRating: number | null;
  latestUscfCurrent: RatingSnapshotDto | null;
  latestUscfOfficial: RatingSnapshotDto | null;
  upcomingUscfOfficial: RatingSnapshotDto | null;
  latestChessCom: RatingSnapshotDto | null;
  latestChessComRating: number | null;
  latestStanding: StandingDto | null;
}

export interface RatingSyncResultDto {
  syncedAt: string;
  totalStudents: number;
  succeeded: number;
  failed: number;
  inserted: number;
  updated: number;
  unchanged: number;
  standingsInserted?: number;
  standingsUpdated?: number;
  officialSupplementsFetched?: number;
  standingsFetched?: number;
  uscfApiCalls?: number;
  rateLimited?: boolean;
  remainingCount?: number;
  latestPublishedTopReportDate?: string | null;
  results: RatingSyncStudentResult[];
}

export type RatingSyncStreamEvent =
  | {
      type: "start";
      syncedAt: string;
      totalStudents: number;
      latestPublishedTopReportDate: string | null;
    }
  | {
      type: "student";
      completed: number;
      total: number;
      result: RatingSyncStudentResult;
      patch: StudentSyncLivePatch;
    }
  | {
      type: "done";
      summary: RatingSyncResultDto;
    }
  | {
      type: "error";
      error: string;
    };

export type UscfSyncStudentResult = RatingSyncStudentResult;
export type UscfSyncResultDto = RatingSyncResultDto;

export interface StandingDto {
  id: number;
  studentId: number;
  type: string;
  datetime: string;
  ranking: number;
}

export interface ClassDto {
  id: number;
  name: string;
  type: string;
  location: ClassLocation;
  capacity: number;
  duration: number;
  schedules: ClassScheduleDto[];
  enrolledCount: number;
  sessionCount: number;
  createdAt: string;
}

export interface SessionDto {
  id: number;
  classId: number | null;
  className: string | null;
  classType: string | null;
  classLocation: ClassLocation | null;
  classDuration: number | null;
  classScheduleId: number | null;
  scheduleOverrideId: number | null;
  title: string | null;
  durationOverride: number | null;
  effectiveDuration: number | null;
  studentIds: number[];
  students: RefItem[];
  datetime: string;
  pricePerStudentOverride: number | null;
  effectiveRatePerStudent: number;
}

export interface PaymentDto {
  id: number;
  householdId: number;
  householdLabel: string;
  payerName: string | null;
  datetime: string;
  amount: number;
  source: PaymentSource;
  note: string | null;
}

export type BalanceStatus = "owes" | "overpaid" | "settled";

export interface HouseholdMonthSessionDto {
  sessionId: number;
  studentId: number;
  studentName: string;
  datetime: string;
  classId: number | null;
  className: string | null;
  classLocation: ClassLocation | null;
  classDuration: number | null;
  effectiveDuration: number | null;
  isCustomDuration: boolean;
  attendeeCount: number;
  rate: number;
  isCustomRate: boolean;
}

export interface HouseholdMonthlyBalanceDto {
  householdId: number;
  householdLabel: string;
  parentNames: string[];
  students: StudentOptionItem[];
  hasActiveStudent: boolean;
  priorBalance: number;
  monthSessionCount: number;
  monthCharged: number;
  monthPaid: number;
  endingBalance: number;
  status: BalanceStatus;
  hasActivityOrBalance: boolean;
  sessions: HouseholdMonthSessionDto[];
  payments: PaymentDto[];
}

export interface UnassignedStudentBalanceDto {
  studentId: number;
  studentName: string;
  isActive: boolean;
  priorCharged: number;
  monthSessionCount: number;
  monthCharged: number;
  totalUnpaid: number;
}

export interface MonthlyBookkeepingKpisDto {
  earned: number;
  collected: number;
  totalOwed: number;
  totalOverpaid: number;
  owesCount: number;
  overpaidCount: number;
  settledActiveCount: number;
  activeHouseholdCount: number;
  unassignedOwedCount: number;
  unassignedOwedTotal: number;
  sessionCount: number;
  attendanceCount: number;
  bySource: Record<PaymentSource, number>;
}

export interface MonthlyEarningsDto {
  month: string;
  sessionCount: number;
  attendanceCount: number;
  earned: number;
  collected: number;
  bySource: Record<PaymentSource, number>;
}

export interface YearlyEarningsDto {
  year: string;
  sessionCount: number;
  attendanceCount: number;
  earned: number;
  collected: number;
  bySource: Record<PaymentSource, number>;
}

export interface PaymentsBookkeepingPayloadDto {
  selectedMonth: string;
  currentMonth: string;
  householdRows: HouseholdMonthlyBalanceDto[];
  unassignedStudentRows: UnassignedStudentBalanceDto[];
  kpis: MonthlyBookkeepingKpisDto;
  monthPayments: PaymentDto[];
  monthlyEarnings: MonthlyEarningsDto[];
  yearlyEarnings: YearlyEarningsDto[];
}

export interface StudentSummaryDto {
  id: number;
  name: string;
  gender: StudentGender | null;
  isActive: boolean;
  uscfId: string | null;
  chessComId: string | null;
  uscfSyncedAt: string | null;
  chessComSyncedAt: string | null;
  uscfSyncError: string | null;
  chessComSyncError: string | null;
  uscfLastEventDate: string | null;
  startDate: string | null;
  startingRating: number | null;
  birthday: string | null;
  grade: string | null;
  city: string | null;
  classIds: number[];
  classes: RefItem[];
  baseClassIds: number[];
  baseClasses: RefItem[];
  tempClassIds: number[];
  activeOverrideCount: number;
  upcomingOverrideCount: number;
  enrollmentOverrides: EnrollmentOverrideDto[];
  latestUscfRating: number | null;
  latestUscfCurrent: RatingSnapshotDto | null;
  latestUscfOfficial: RatingSnapshotDto | null;
  upcomingUscfOfficial: RatingSnapshotDto | null;
  latestChessCom: RatingSnapshotDto | null;
  latestChessComRating: number | null;
  latestStanding: StandingDto | null;
  sessionCount: number;
  lastSessionAt: string | null;
  createdAt: string;
}

export interface StudentDetailDto {
  id: number;
  name: string;
  gender: StudentGender | null;
  isActive: boolean;
  uscfId: string | null;
  chessComId: string | null;
  uscfSyncedAt: string | null;
  chessComSyncedAt: string | null;
  uscfSyncError: string | null;
  chessComSyncError: string | null;
  uscfLastEventDate: string | null;
  startDate: string | null;
  startingRating: number | null;
  birthday: string | null;
  grade: string | null;
  city: string | null;
  existingCities: string[];
  classIds: number[];
  classes: ClassDto[];
  baseClassIds: number[];
  baseClasses: ClassDto[];
  tempClassIds: number[];
  enrollmentOverrides: EnrollmentOverrideDto[];
  allClasses: ClassDto[];
  ratings: RatingDto[];
  standings: StandingDto[];
  sessions: SessionDto[];
  householdId: number | null;
  household: HouseholdOptionDto | null;
  allHouseholds: HouseholdOptionDto[];
  payments: PaymentDto[];
  studentTotalCharged: number;
  totalPaid: number;
  totalCharged: number;
  currentBalance: number;
  createdAt: string;
}

export interface DashboardStatsDto {
  totalStudents: number;
  femaleCount: number;
  maleCount: number;
  activeClasses: number;
  avgUscfLive: number | null;
  uscfRatedCount: number;
  uscfGainers: number;
  uscfDecliners: number;
}

export interface PaymentSummaryDto {
  totalPaid: number;
  paidThisMonth: number;
  bySource: Record<PaymentSource, number>;
}

export interface AvailabilityRuleDto {
  id: number;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
}

export interface AvailabilityOverrideDto {
  id: number;
  seriesId: string | null;
  seriesCount?: number;
  date: string;
  startTime: string;
  endTime: string;
  kind: AvailabilityOverrideKind;
  note: string | null;
}

export interface ScheduleOverrideDto {
  id: number;
  seriesId: string | null;
  kind: ScheduleOverrideKind;
  classId: number | null;
  classScheduleId: number | null;
  studentId: number | null;
  title: string | null;
  location: ClassLocation | null;
  originalDate: string | null;
  targetDate: string | null;
  targetStartTime: string | null;
  duration: number | null;
  note: string | null;
}

export interface TimeIntervalDto {
  startMin: number;
  endMin: number;
  startTime: string;
  endTime: string;
  durationMin: number;
}

export type CalendarEventSource = "permanent" | "rescheduled" | "irregular";

export interface CalendarStudentOption extends RefItem {
  isActive: boolean;
  classIds: number[];
}

export interface CalendarLoggedSessionDto {
  id: number;
  className?: string | null;
  title?: string | null;
  datetime: string;
  durationOverride: number | null;
  effectiveDuration: number | null;
  studentIds: number[];
  students: RefItem[];
  pricePerStudentOverride: number | null;
  effectiveRatePerStudent: number;
}

export interface CalendarEventDto {
  key: string;
  source: CalendarEventSource;
  date: string;
  dayOfWeek: number;
  startTime: string;
  startMin: number;
  endMin: number;
  duration: number;
  title: string;
  classId: number | null;
  className: string | null;
  classType: string | null;
  classScheduleId: number | null;
  studentId: number | null;
  studentName: string | null;
  location: ClassLocation;
  enrolledCount: number | null;
  capacity: number | null;
  scheduledStudents: CalendarScheduledStudentDto[];
  awayStudents: CalendarAwayStudentDto[];
  overrideId: number | null;
  seriesId: string | null;
  seriesCount: number;
  originalDate: string | null;
  originalStartTime: string | null;
  movedFromLabel: string | null;
  note: string | null;
  outsideAvailability: boolean;
  loggedSession: CalendarLoggedSessionDto | null;
}

export interface CalendarGhostEventDto {
  key: string;
  kind: "moved_away" | "cancelled";
  date: string;
  startTime: string;
  startMin: number;
  endMin: number;
  duration: number;
  classId: number;
  className: string;
  classScheduleId: number;
  overrideId: number;
  seriesId: string | null;
  seriesCount: number;
  movedToLabel: string | null;
  note: string | null;
}

export interface CalendarDayDto {
  date: string;
  dayOfWeek: number;
  shortDay: string;
  dateLabel: string;
  isToday: boolean;
  effectiveAvailability: TimeIntervalDto[];
  availableSlots: TimeIntervalDto[];
  events: CalendarEventDto[];
  ghostEvents: CalendarGhostEventDto[];
  availabilityOverrides: AvailabilityOverrideDto[];
}

export interface WeekCalendarDto {
  weekStart: string;
  weekEnd: string;
  rangeLabel: string;
  timezoneAbbr: string;
  todayDate: string;
  nowMinutesFromMidnight: number;
  days: CalendarDayDto[];
}
