export const RATING_SOURCES = ["USCF", "USCF Official", "chess.com"] as const;
export type RatingSource = (typeof RATING_SOURCES)[number];

export const STUDENT_GENDERS = ["male", "female"] as const;
export type StudentGender = (typeof STUDENT_GENDERS)[number];

export const CLASS_LOCATIONS = ["online", "in person"] as const;
export type ClassLocation = (typeof CLASS_LOCATIONS)[number];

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

export const WEEKDAYS = [
  { value: 1, short: "Mon", label: "Monday" },
  { value: 2, short: "Tue", label: "Tuesday" },
  { value: 3, short: "Wed", label: "Wednesday" },
  { value: 4, short: "Thu", label: "Thursday" },
  { value: 5, short: "Fri", label: "Friday" },
  { value: 6, short: "Sat", label: "Saturday" },
  { value: 0, short: "Sun", label: "Sunday" },
] as const;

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
  results: RatingSyncStudentResult[];
}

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
  studentIds: number[];
  students: RefItem[];
  datetime: string;
}

export interface PaymentDto {
  id: number;
  studentId: number;
  studentName: string;
  datetime: string;
  amount: number;
  source: PaymentSource;
}

export interface StudentSummaryDto {
  id: number;
  name: string;
  gender: StudentGender | null;
  uscfId: string | null;
  chessComId: string | null;
  startDate: string | null;
  birthday: string | null;
  classIds: number[];
  classes: RefItem[];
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
  uscfId: string | null;
  chessComId: string | null;
  startDate: string | null;
  birthday: string | null;
  classIds: number[];
  classes: ClassDto[];
  allClasses: ClassDto[];
  ratings: RatingDto[];
  standings: StandingDto[];
  sessions: SessionDto[];
  payments: PaymentDto[];
  totalPaid: number;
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
