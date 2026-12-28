import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const households = pgTable("households", {
  id: serial("id").primaryKey(),
  parentNames: text("parent_names").array().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const students = pgTable(
  "students",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    gender: text("gender"),
    isActive: boolean("is_active").default(true).notNull(),
    householdId: integer("household_id").references(() => households.id, {
      onDelete: "set null",
    }),
    uscfId: text("uscf_id"),
    chessComId: text("chess_com_id"),
    uscfSyncedAt: timestamp("uscf_synced_at", { withTimezone: true }),
    chessComSyncedAt: timestamp("chess_com_synced_at", { withTimezone: true }),
    uscfSyncError: text("uscf_sync_error"),
    chessComSyncError: text("chess_com_sync_error"),
    uscfOfficialSyncedCycle: date("uscf_official_synced_cycle"),
    uscfStandingsSyncedReportDate: date("uscf_standings_synced_report_date"),
    uscfLastEventDate: date("uscf_last_event_date"),
    startDate: date("start_date"),
    startingRating: integer("starting_rating"),
    birthday: date("birthday"),
    grade: text("grade"),
    city: text("city"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("students_household_id_idx").on(table.householdId)]
);

export const classes = pgTable("classes", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  type: text("type").notNull(),
  location: text("location").notNull(),
  capacity: integer("capacity").notNull(),
  duration: integer("duration").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const classSchedules = pgTable(
  "class_schedules",
  {
    id: serial("id").primaryKey(),
    classId: integer("class_id")
      .notNull()
      .references(() => classes.id, { onDelete: "cascade" }),
    dayOfWeek: integer("day_of_week").notNull(),
    startTime: text("start_time").notNull(),
  },
  (table) => [
    unique("class_schedules_class_day_time_unique").on(
      table.classId,
      table.dayOfWeek,
      table.startTime
    ),
  ]
);

export const studentClasses = pgTable(
  "student_classes",
  {
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "cascade" }),
    classId: integer("class_id")
      .notNull()
      .references(() => classes.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.studentId, table.classId] })]
);

export const enrollmentOverrides = pgTable(
  "enrollment_overrides",
  {
    id: serial("id").primaryKey(),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    classId: integer("class_id").references(() => classes.id, {
      onDelete: "cascade",
    }),
    replacesClassId: integer("replaces_class_id").references(() => classes.id, {
      onDelete: "cascade",
    }),
    startDate: date("start_date").notNull(),
    endDate: date("end_date").notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("enrollment_overrides_student_id_idx").on(table.studentId),
    index("enrollment_overrides_dates_idx").on(table.startDate, table.endDate),
    index("enrollment_overrides_class_id_idx").on(table.classId),
    index("enrollment_overrides_replaces_class_id_idx").on(
      table.replacesClassId
    ),
  ]
);

export const ratings = pgTable("ratings", {
  id: serial("id").primaryKey(),
  studentId: integer("student_id")
    .notNull()
    .references(() => students.id, { onDelete: "cascade" }),
  source: text("source").notNull(),
  rating: integer("rating").notNull(),
  supplementDate: date("supplement_date"),
  isProvisional: boolean("is_provisional"),
  provisionalGames: integer("provisional_games"),
  recordedAt: timestamp("recorded_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const standings = pgTable("standings", {
  id: serial("id").primaryKey(),
  studentId: integer("student_id")
    .notNull()
    .references(() => students.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  datetime: timestamp("datetime", { withTimezone: true }).notNull(),
  ranking: integer("ranking").notNull(),
});

export const incomingPayments = pgTable(
  "incoming_payments",
  {
    id: serial("id").primaryKey(),
    status: text("status").notNull().default("pending"),
    emailMessageId: text("email_message_id").notNull(),
    transactionRef: text("transaction_ref"),
    parsedSource: text("parsed_source"),
    parseStatus: text("parse_status").notNull().default("parsed"),
    amount: numeric("amount", { precision: 10, scale: 2 }),
    paymentDatetime: timestamp("payment_datetime", { withTimezone: true }),
    payerName: text("payer_name"),
    payerEmail: text("payer_email"),
    memo: text("memo"),
    suggestedHouseholdId: integer("suggested_household_id").references(
      () => households.id,
      { onDelete: "set null" }
    ),
    matchReason: text("match_reason"),
    rawSubject: text("raw_subject"),
    rawFrom: text("raw_from"),
    rawTo: text("raw_to"),
    rawText: text("raw_text"),
    emailReceivedAt: timestamp("email_received_at", {
      withTimezone: true,
    }).notNull(),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("incoming_payments_email_message_id_unique").on(
      table.emailMessageId
    ),
    uniqueIndex("incoming_payments_source_tx_ref_unique")
      .on(table.parsedSource, table.transactionRef)
      .where(
        sql`${table.parsedSource} IS NOT NULL AND ${table.transactionRef} IS NOT NULL`
      ),
    index("incoming_payments_status_created_idx").on(
      table.status,
      table.createdAt
    ),
  ]
);

export const householdPayers = pgTable(
  "household_payers",
  {
    id: serial("id").primaryKey(),
    householdId: integer("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    source: text("source"),
    payerNameNormalized: text("payer_name_normalized"),
    payerEmailNormalized: text("payer_email_normalized"),
    displayLabel: text("display_label").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("household_payers_household_id_idx").on(table.householdId),
    index("household_payers_email_norm_idx").on(table.payerEmailNormalized),
    index("household_payers_name_norm_idx").on(table.payerNameNormalized),
  ]
);

export const payments = pgTable(
  "payments",
  {
    id: serial("id").primaryKey(),
    householdId: integer("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "restrict" }),
    payerName: text("payer_name"),
    datetime: timestamp("datetime", { withTimezone: true }).notNull(),
    amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
    source: text("source").notNull(),
    note: text("note"),
    incomingPaymentId: integer("incoming_payment_id").references(
      () => incomingPayments.id,
      { onDelete: "set null" }
    ),
  },
  (table) => [
    index("payments_household_id_idx").on(table.householdId),
    index("payments_incoming_payment_id_idx").on(table.incomingPaymentId),
  ]
);

export const sessions = pgTable(
  "sessions",
  {
    id: serial("id").primaryKey(),
    classId: integer("class_id").references(() => classes.id, {
      onDelete: "set null",
    }),
    classScheduleId: integer("class_schedule_id").references(
      () => classSchedules.id,
      { onDelete: "set null" }
    ),
    scheduleOverrideId: integer("schedule_override_id").references(
      () => scheduleOverrides.id,
      { onDelete: "set null" }
    ),
    className: text("class_name"),
    title: text("title"),
    datetime: timestamp("datetime", { withTimezone: true }).notNull(),
    duration: integer("duration"),
    pricePerStudent: numeric("price_per_student", { precision: 10, scale: 2 }),
  },
  (table) => [
    uniqueIndex("sessions_schedule_override_id_unique")
      .on(table.scheduleOverrideId)
      .where(sql`${table.scheduleOverrideId} IS NOT NULL`),
    index("sessions_datetime_idx").on(table.datetime),
    index("sessions_class_schedule_id_idx").on(table.classScheduleId),
  ]
);

export const sessionStudents = pgTable(
  "session_students",
  {
    sessionId: integer("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.studentId] })]
);

export const scheduleOverrides = pgTable(
  "schedule_overrides",
  {
    id: serial("id").primaryKey(),
    seriesId: text("series_id"),
    kind: text("kind").notNull(),
    classId: integer("class_id").references(() => classes.id, {
      onDelete: "set null",
    }),
    classScheduleId: integer("class_schedule_id").references(
      () => classSchedules.id,
      { onDelete: "cascade" }
    ),
    studentId: integer("student_id").references(() => students.id, {
      onDelete: "set null",
    }),
    title: text("title"),
    location: text("location"),
    originalDate: date("original_date"),
    targetDate: date("target_date"),
    targetStartTime: text("target_start_time"),
    duration: integer("duration"),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("schedule_overrides_slot_date_unique")
      .on(table.classScheduleId, table.originalDate)
      .where(
        sql`${table.classScheduleId} IS NOT NULL AND ${table.originalDate} IS NOT NULL`
      ),
    index("schedule_overrides_original_date_idx").on(table.originalDate),
    index("schedule_overrides_target_date_idx").on(table.targetDate),
    index("schedule_overrides_series_id_idx").on(table.seriesId),
  ]
);

export const availabilityRules = pgTable(
  "availability_rules",
  {
    id: serial("id").primaryKey(),
    dayOfWeek: integer("day_of_week").notNull(),
    startTime: text("start_time").notNull(),
    endTime: text("end_time").notNull(),
  },
  (table) => [
    unique("availability_rules_day_start_end_unique").on(
      table.dayOfWeek,
      table.startTime,
      table.endTime
    ),
  ]
);

export const availabilityOverrides = pgTable(
  "availability_overrides",
  {
    id: serial("id").primaryKey(),
    seriesId: text("series_id"),
    date: date("date").notNull(),
    startTime: text("start_time").notNull(),
    endTime: text("end_time").notNull(),
    kind: text("kind").notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("availability_overrides_date_idx").on(table.date),
    index("availability_overrides_series_id_idx").on(table.seriesId),
  ]
);

export const gradeRollovers = pgTable(
  "grade_rollovers",
  {
    id: serial("id").primaryKey(),
    rolloverYear: integer("rollover_year").notNull(),
    executionId: text("execution_id"),
    updatedCount: integer("updated_count").notNull().default(0),
    unchangedCount: integer("unchanged_count").notNull().default(0),
    ranAt: timestamp("ran_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("grade_rollovers_year_unique").on(table.rolloverYear),
    uniqueIndex("grade_rollovers_execution_id_unique")
      .on(table.executionId)
      .where(sql`${table.executionId} IS NOT NULL`),
  ]
);

export type HouseholdRow = typeof households.$inferSelect;
export type NewHouseholdRow = typeof households.$inferInsert;
export type StudentRow = typeof students.$inferSelect;
export type NewStudentRow = typeof students.$inferInsert;
export type ClassRow = typeof classes.$inferSelect;
export type NewClassRow = typeof classes.$inferInsert;
export type ClassScheduleRow = typeof classSchedules.$inferSelect;
export type EnrollmentOverrideRow = typeof enrollmentOverrides.$inferSelect;
export type NewEnrollmentOverrideRow = typeof enrollmentOverrides.$inferInsert;
export type ScheduleOverrideRow = typeof scheduleOverrides.$inferSelect;
export type AvailabilityRuleRow = typeof availabilityRules.$inferSelect;
export type AvailabilityOverrideRow = typeof availabilityOverrides.$inferSelect;
export type RatingRow = typeof ratings.$inferSelect;
export type StandingRow = typeof standings.$inferSelect;
export type PaymentRow = typeof payments.$inferSelect;
export type IncomingPaymentRow = typeof incomingPayments.$inferSelect;
export type HouseholdPayerRow = typeof householdPayers.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;
export type GradeRolloverRow = typeof gradeRollovers.$inferSelect;
