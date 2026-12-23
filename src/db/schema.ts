import {
  boolean,
  date,
  integer,
  numeric,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

export const students = pgTable("students", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  gender: text("gender"),
  uscfId: text("uscf_id"),
  chessComId: text("chess_com_id"),
  startDate: date("start_date"),
  birthday: date("birthday"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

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

export const payments = pgTable("payments", {
  id: serial("id").primaryKey(),
  studentId: integer("student_id")
    .notNull()
    .references(() => students.id, { onDelete: "cascade" }),
  datetime: timestamp("datetime", { withTimezone: true }).notNull(),
  amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
  source: text("source").notNull(),
});

export const sessions = pgTable("sessions", {
  id: serial("id").primaryKey(),
  classId: integer("class_id").references(() => classes.id, {
    onDelete: "set null",
  }),
  datetime: timestamp("datetime", { withTimezone: true }).notNull(),
});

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

export type StudentRow = typeof students.$inferSelect;
export type NewStudentRow = typeof students.$inferInsert;
export type ClassRow = typeof classes.$inferSelect;
export type NewClassRow = typeof classes.$inferInsert;
export type ClassScheduleRow = typeof classSchedules.$inferSelect;
export type RatingRow = typeof ratings.$inferSelect;
export type StandingRow = typeof standings.$inferSelect;
export type PaymentRow = typeof payments.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;
