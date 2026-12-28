import { z } from "zod";
import {
  AVAILABILITY_OVERRIDE_KINDS,
  CLASS_LOCATIONS,
  ENROLLMENT_OVERRIDE_KINDS,
  INCOMING_PAYMENT_SOURCES,
  PAYMENT_SOURCES,
  RATING_SOURCES,
  STUDENT_GENDERS,
} from "./types";
import { timeToMinutes } from "./format";
import { isValidIsoDate } from "./pacific-time";

const nullableTrimmedString = (maxLen: number, label: string) =>
  z
    .string({ error: `${label} must be a string.` })
    .trim()
    .max(maxLen, `${label} must be ${maxLen} characters or fewer.`)
    .nullable()
    .optional()
    .transform((val) => {
      if (val === undefined) return undefined;
      if (val === null || val === "") return null;
      return val;
    });

const isoDateString = (label: string) =>
  z
    .string({ error: `${label} must be a string.` })
    .trim()
    .nullable()
    .optional()
    .refine(
      (val) => {
        if (val === undefined || val === null || val === "") return true;
        return /^\d{4}-\d{2}-\d{2}$/.test(val);
      },
      { message: `${label} must use YYYY-MM-DD format.` }
    )
    .transform((val) => {
      if (val === undefined) return undefined;
      if (val === null || val === "") return null;
      return val;
    });

const isoDateTimeString = (label: string) =>
  z
    .string({ error: `${label} is required.` })
    .trim()
    .min(1, `${label} is required.`)
    .refine((val) => !Number.isNaN(Date.parse(val)), {
      message: `${label} must be a valid date and time.`,
    });

const uniquePositiveIntArray = (label: string) =>
  z
    .array(
      z
        .number({ error: `${label} must be a number.` })
        .int(`${label} must be a whole number.`)
        .positive(`${label} must be positive.`)
    )
    .transform((ids) => Array.from(new Set(ids)));

const nullableGender = z
  .union([z.enum(STUDENT_GENDERS), z.literal("")])
  .nullable()
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    if (val === null || val === "") return null;
    return val;
  });

const nullableStartingRating = z
  .number({ error: "Starting rating must be a number." })
  .int("Starting rating must be a whole number.")
  .min(100, "Starting rating must be at least 100.")
  .max(3500, "Starting rating must be 3500 or less.")
  .nullable()
  .optional();

export const studentInputSchema = z.object({
  name: z
    .string({ error: "Name is required." })
    .trim()
    .min(1, "Name cannot be empty.")
    .max(120, "Name must be 120 characters or fewer."),
  gender: nullableGender,
  isActive: z.boolean().optional().default(true),
  uscfId: nullableTrimmedString(40, "USCF ID"),
  chessComId: nullableTrimmedString(60, "chess.com ID"),
  startDate: isoDateString("Start date"),
  startingRating: nullableStartingRating,
  birthday: isoDateString("Birthday"),
  grade: nullableTrimmedString(30, "Grade"),
  city: nullableTrimmedString(80, "City"),
  householdId: z
    .number({ error: "Household must be a number." })
    .int("Household must be a whole number.")
    .positive("Household must be positive.")
    .nullable()
    .optional(),
  classIds: uniquePositiveIntArray("Class ID").optional().default([]),
});

export const studentPatchSchema = z
  .object({
    name: z
      .string({ error: "Name must be a string." })
      .trim()
      .min(1, "Name cannot be empty.")
      .max(120, "Name must be 120 characters or fewer.")
      .optional(),
    gender: nullableGender,
    isActive: z.boolean().optional(),
    uscfId: nullableTrimmedString(40, "USCF ID"),
    chessComId: nullableTrimmedString(60, "chess.com ID"),
    startDate: isoDateString("Start date"),
    startingRating: nullableStartingRating,
    birthday: isoDateString("Birthday"),
    grade: nullableTrimmedString(30, "Grade"),
    city: nullableTrimmedString(80, "City"),
    householdId: z
      .number({ error: "Household must be a number." })
      .int("Household must be a whole number.")
      .positive("Household must be positive.")
      .nullable()
      .optional(),
    classIds: uniquePositiveIntArray("Class ID").optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.gender !== undefined ||
      data.isActive !== undefined ||
      data.uscfId !== undefined ||
      data.chessComId !== undefined ||
      data.startDate !== undefined ||
      data.startingRating !== undefined ||
      data.birthday !== undefined ||
      data.grade !== undefined ||
      data.city !== undefined ||
      data.householdId !== undefined ||
      data.classIds !== undefined,
    { message: "Provide at least one field to update." }
  );

export const ratingInputSchema = z.object({
  studentId: z
    .number({ error: "Student is required." })
    .int()
    .positive("Student is required."),
  source: z.enum(RATING_SOURCES, {
    error: "Source must be USCF, USCF Official, or chess.com.",
  }),
  rating: z
    .number({ error: "Rating must be a number." })
    .int("Rating must be a whole number.")
    .min(100, "Rating must be at least 100.")
    .max(3500, "Rating must be 3500 or less."),
  supplementDate: isoDateString("Supplement date"),
  isProvisional: z
    .boolean({ error: "Provisional must be true or false." })
    .nullable()
    .optional(),
  provisionalGames: z
    .number({ error: "Provisional games must be a number." })
    .int("Provisional games must be a whole number.")
    .min(0, "Provisional games cannot be negative.")
    .max(25, "Provisional ratings have fewer than 26 games.")
    .nullable()
    .optional(),
  recordedAt: isoDateTimeString("Date and time").optional(),
});

export const ratingSyncInputSchema = z.object({
  studentId: z.number().int().positive().optional(),
  studentIds: uniquePositiveIntArray("Student ID")
    .refine((ids) => ids.length <= 100, {
      message: "At most 100 students per sync batch.",
    })
    .optional(),
  status: z.enum(["active", "inactive"]).optional(),
  stream: z.boolean().optional(),
  latestPublishedTopReportDate: isoDateString("Top report date"),
});

export const uscfSyncInputSchema = ratingSyncInputSchema;

export const standingInputSchema = z.object({
  studentId: z
    .number({ error: "Student is required." })
    .int()
    .positive("Student is required."),
  type: z
    .string({ error: "Standing type is required." })
    .trim()
    .min(1, "Standing type cannot be empty.")
    .max(120, "Standing type must be 120 characters or fewer."),
  datetime: isoDateTimeString("Date and time"),
  ranking: z
    .number({ error: "Ranking must be a number." })
    .int("Ranking must be a whole number.")
    .min(1, "Ranking must be at least 1.")
    .max(100000, "Ranking seems too large."),
});

export const classScheduleSlotSchema = z.object({
  dayOfWeek: z
    .number({ error: "Weekday is required." })
    .int("Weekday must be a whole number.")
    .min(0, "Weekday must be between 0 (Sunday) and 6 (Saturday).")
    .max(6, "Weekday must be between 0 (Sunday) and 6 (Saturday)."),
  startTime: z
    .string({ error: "Start time is required." })
    .trim()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Start time must use HH:MM (24-hour) format."),
});

const uniqueScheduleSlots = z
  .array(classScheduleSlotSchema)
  .max(21, "A class can have at most 21 weekly time slots.")
  .transform((slots) => {
    const seen = new Set<string>();
    const deduped: { dayOfWeek: number; startTime: string }[] = [];
    for (const slot of slots) {
      const key = `${slot.dayOfWeek}-${slot.startTime}`;
      if (!seen.has(key)) {
        seen.add(key);
        deduped.push({ dayOfWeek: slot.dayOfWeek, startTime: slot.startTime });
      }
    }
    return deduped.sort((a, b) => {
      const dayDiff = a.dayOfWeek - b.dayOfWeek;
      if (dayDiff !== 0) return dayDiff;
      return a.startTime.localeCompare(b.startTime);
    });
  });

const allowedDurationSchema = z
  .number({ error: "Duration must be 30 or 60 minutes." })
  .int("Duration must be 30 or 60 minutes.")
  .refine((val) => val === 30 || val === 60, {
    message: "Duration must be 30 or 60 minutes.",
  });

const nullableAllowedDurationSchema = allowedDurationSchema
  .nullable()
  .optional();

export const classInputSchema = z.object({
  name: z
    .string({ error: "Class name is required." })
    .trim()
    .min(1, "Class name cannot be empty.")
    .max(120, "Class name must be 120 characters or fewer."),
  type: z
    .string({ error: "Class type is required." })
    .trim()
    .min(1, "Class type cannot be empty.")
    .max(60, "Class type must be 60 characters or fewer."),
  location: z.enum(CLASS_LOCATIONS, {
    error: "Location must be online or in person.",
  }),
  capacity: z
    .number({ error: "Capacity must be a number." })
    .int("Capacity must be a whole number.")
    .min(1, "Capacity must be at least 1.")
    .max(500, "Capacity must be 500 or less."),
  duration: allowedDurationSchema,
  schedules: uniqueScheduleSlots.optional().default([]),
});

export const classPatchSchema = classInputSchema
  .omit({ schedules: true })
  .partial()
  .extend({
    schedules: uniqueScheduleSlots.optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.type !== undefined ||
      data.location !== undefined ||
      data.capacity !== undefined ||
      data.duration !== undefined ||
      data.schedules !== undefined,
    { message: "Provide at least one field to update." }
  );

const nullablePriceOverride = z
  .number({ error: "Rate override must be a number." })
  .finite("Rate override must be a valid number.")
  .min(0, "Rate override cannot be negative.")
  .max(10000, "Rate override seems too large.")
  .transform((n) => Math.round(n * 100) / 100)
  .nullable()
  .optional();

export const sessionInputSchema = z
  .object({
    classId: z
      .number({ error: "Class must be a number." })
      .int()
      .positive("Class must be positive.")
      .nullable()
      .optional(),
    classScheduleId: z
      .number({ error: "Schedule slot must be a number." })
      .int()
      .positive()
      .nullable()
      .optional(),
    scheduleOverrideId: z
      .number({ error: "Schedule override must be a number." })
      .int()
      .positive()
      .nullable()
      .optional(),
    className: nullableTrimmedString(120, "Class name"),
    title: nullableTrimmedString(120, "Title"),
    studentIds: uniquePositiveIntArray("Student ID").optional().default([]),
    datetime: isoDateTimeString("Date and time"),
    duration: nullableAllowedDurationSchema,
    pricePerStudent: nullablePriceOverride,
  })
  .refine(
    (data) =>
      (typeof data.classId === "number" && data.classId > 0) ||
      (typeof data.scheduleOverrideId === "number" &&
        data.scheduleOverrideId > 0),
    { message: "Select a class or calendar event to log." }
  );

export const sessionPatchSchema = z
  .object({
    classId: z
      .number({ error: "Class must be a number." })
      .int()
      .positive("Class must be positive.")
      .nullable()
      .optional(),
    className: nullableTrimmedString(120, "Class name"),
    title: nullableTrimmedString(120, "Title"),
    studentIds: uniquePositiveIntArray("Student ID").optional(),
    datetime: isoDateTimeString("Date and time").optional(),
    duration: nullableAllowedDurationSchema,
    pricePerStudent: nullablePriceOverride,
  })
  .refine(
    (data) =>
      data.classId !== undefined ||
      data.className !== undefined ||
      data.title !== undefined ||
      data.studentIds !== undefined ||
      data.datetime !== undefined ||
      data.duration !== undefined ||
      data.pricePerStudent !== undefined,
    { message: "Provide at least one field to update." }
  );

export const parentNamesSchema = z
  .array(
    z
      .string({ error: "Parent name must be a string." })
      .trim()
      .max(120, "Parent name must be 120 characters or fewer.")
  )
  .max(10, "A household can list at most 10 parent names.")
  .transform((names) => {
    const seen = new Set<string>();
    const deduped: string[] = [];
    for (const raw of names) {
      const cleaned = raw.trim().replace(/\s+/g, " ");
      const key = cleaned.toLowerCase();
      if (cleaned && !seen.has(key)) {
        seen.add(key);
        deduped.push(cleaned);
      }
    }
    return deduped;
  });

export const householdCreateSchema = z.object({
  parentNames: parentNamesSchema.default([]),
  studentId: z
    .number({ error: "Student must be a number." })
    .int("Student must be a whole number.")
    .positive("Student must be positive.")
    .optional(),
});

export const householdPatchSchema = z.object({
  parentNames: parentNamesSchema,
});

export const paymentInputSchema = z.object({
  householdId: z
    .number({ error: "Household is required." })
    .int()
    .positive("Household is required."),
  payerName: nullableTrimmedString(120, "Paid by"),
  datetime: isoDateTimeString("Date and time"),
  amount: z
    .number({ error: "Amount must be a number." })
    .finite("Amount must be a valid number.")
    .positive("Amount must be greater than 0.")
    .max(1000000, "Amount seems too large.")
    .transform((n) => Math.round(n * 100) / 100),
  source: z.enum(PAYMENT_SOURCES, {
    error: "Source must be paypal, zelle, or cash.",
  }),
  note: nullableTrimmedString(240, "Note"),
});

export const paymentPatchSchema = z
  .object({
    householdId: z
      .number({ error: "Household must be a number." })
      .int()
      .positive("Household must be positive.")
      .optional(),
    payerName: nullableTrimmedString(120, "Paid by"),
    datetime: isoDateTimeString("Date and time").optional(),
    amount: z
      .number({ error: "Amount must be a number." })
      .finite("Amount must be a valid number.")
      .positive("Amount must be greater than 0.")
      .max(1000000, "Amount seems too large.")
      .transform((n) => Math.round(n * 100) / 100)
      .optional(),
    source: z
      .enum(PAYMENT_SOURCES, {
        error: "Source must be paypal, zelle, or cash.",
      })
      .optional(),
    note: nullableTrimmedString(240, "Note"),
  })
  .refine(
    (data) =>
      data.householdId !== undefined ||
      data.payerName !== undefined ||
      data.datetime !== undefined ||
      data.amount !== undefined ||
      data.source !== undefined ||
      data.note !== undefined,
    { message: "Provide at least one field to update." }
  );

export function parsePositiveIntId(rawId: string): number | null {
  if (!/^\d+$/.test(rawId)) {
    return null;
  }
  const parsed = Number(rawId);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return null;
  }
  return parsed;
}

const hhmmStartTimeSchema = z
  .string({ error: "Start time is required." })
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Start time must use HH:MM (24-hour) format.");

const hhmmEndTimeSchema = z
  .string({ error: "End time is required." })
  .trim()
  .regex(
    /^(?:([01]\d|2[0-3]):[0-5]\d|24:00)$/,
    "End time must use HH:MM (24-hour) format (up to 24:00)."
  );

const requiredIsoDateSchema = (label: string) =>
  z
    .string({ error: `${label} is required.` })
    .trim()
    .refine((val) => isValidIsoDate(val), {
      message: `${label} must be a valid YYYY-MM-DD date.`,
    });

const repeatWeeksSchema = z
  .number({ error: "Weeks must be a number." })
  .int("Weeks must be a whole number.")
  .min(1, "Repeat at least 1 week.")
  .max(12, "Repeat at most 12 weeks.")
  .optional()
  .default(1);

const scheduleOverrideRescheduleSchema = z.object({
  kind: z.literal("reschedule"),
  classScheduleId: z
    .number({ error: "Class schedule slot is required." })
    .int()
    .positive("Class schedule slot is required."),
  originalDate: requiredIsoDateSchema("Original date"),
  targetDate: requiredIsoDateSchema("New date"),
  targetStartTime: hhmmStartTimeSchema,
  duration: nullableAllowedDurationSchema,
  repeatWeeks: repeatWeeksSchema,
  note: nullableTrimmedString(300, "Note"),
});

const scheduleOverrideCancelSchema = z.object({
  kind: z.literal("cancel"),
  classScheduleId: z
    .number({ error: "Class schedule slot is required." })
    .int()
    .positive("Class schedule slot is required."),
  originalDate: requiredIsoDateSchema("Original date"),
  repeatWeeks: repeatWeeksSchema,
  note: nullableTrimmedString(300, "Note"),
});

const scheduleOverrideIrregularSchema = z
  .object({
    kind: z.literal("irregular"),
    classId: z
      .number({ error: "Class must be a number." })
      .int()
      .positive()
      .nullable()
      .optional(),
    studentId: z
      .number({ error: "Student must be a number." })
      .int()
      .positive()
      .nullable()
      .optional(),
    title: nullableTrimmedString(120, "Title"),
    location: z
      .enum(CLASS_LOCATIONS, {
        error: "Location must be online or in person.",
      })
      .optional()
      .default("online"),
    targetDate: requiredIsoDateSchema("Date"),
    targetStartTime: hhmmStartTimeSchema,
    duration: allowedDurationSchema.optional().default(60),
    repeatWeeks: repeatWeeksSchema,
    note: nullableTrimmedString(300, "Note"),
  })
  .refine(
    (data) =>
      Boolean(data.title) ||
      (typeof data.classId === "number" && data.classId > 0) ||
      (typeof data.studentId === "number" && data.studentId > 0),
    {
      message: "Provide a title, select a class, or select a student.",
    }
  );

export const scheduleOverrideCreateSchema = z.discriminatedUnion("kind", [
  scheduleOverrideRescheduleSchema,
  scheduleOverrideCancelSchema,
  scheduleOverrideIrregularSchema,
]);

export const scheduleOverridePatchSchema = z
  .object({
    classId: z.number().int().positive().nullable().optional(),
    studentId: z.number().int().positive().nullable().optional(),
    title: nullableTrimmedString(120, "Title"),
    location: z
      .enum(CLASS_LOCATIONS, {
        error: "Location must be online or in person.",
      })
      .nullable()
      .optional(),
    targetDate: requiredIsoDateSchema("Date").optional(),
    targetStartTime: hhmmStartTimeSchema.optional(),
    duration: nullableAllowedDurationSchema,
    note: nullableTrimmedString(300, "Note"),
  })
  .refine(
    (data) =>
      data.classId !== undefined ||
      data.studentId !== undefined ||
      data.title !== undefined ||
      data.location !== undefined ||
      data.targetDate !== undefined ||
      data.targetStartTime !== undefined ||
      data.duration !== undefined ||
      data.note !== undefined,
    { message: "Provide at least one field to update." }
  );

export const availabilityRuleInputSchema = z
  .object({
    dayOfWeek: z
      .number({ error: "Weekday is required." })
      .int()
      .min(0, "Weekday must be between 0 (Sunday) and 6 (Saturday).")
      .max(6, "Weekday must be between 0 (Sunday) and 6 (Saturday)."),
    startTime: hhmmStartTimeSchema,
    endTime: hhmmEndTimeSchema,
  })
  .refine((data) => timeToMinutes(data.endTime) > timeToMinutes(data.startTime), {
    message: "End time must be after start time.",
  });

export const availabilityRulesPutSchema = z.object({
  rules: z
    .array(availabilityRuleInputSchema)
    .max(56, "Too many availability rules."),
});

export const availabilityOverrideCreateSchema = z
  .object({
    date: requiredIsoDateSchema("Date"),
    startTime: hhmmStartTimeSchema,
    endTime: hhmmEndTimeSchema,
    kind: z.enum(AVAILABILITY_OVERRIDE_KINDS, {
      error: "Kind must be available or unavailable.",
    }),
    repeatWeeks: repeatWeeksSchema,
    note: nullableTrimmedString(300, "Note"),
  })
  .refine((data) => timeToMinutes(data.endTime) > timeToMinutes(data.startTime), {
    message: "End time must be after start time.",
  });

export const cancelDaySchema = z.object({
  date: requiredIsoDateSchema("Date"),
  note: nullableTrimmedString(300, "Note"),
  blockAvailability: z.boolean().optional().default(false),
});

const scheduleOverrideUndoRowSchema = z.object({
  seriesId: z.string().nullable().optional(),
  kind: z.enum(["reschedule", "irregular"]),
  classId: z.number().int().positive().nullable().optional(),
  classScheduleId: z.number().int().positive().nullable().optional(),
  studentId: z.number().int().positive().nullable().optional(),
  title: nullableTrimmedString(120, "Title"),
  location: z.enum(CLASS_LOCATIONS).nullable().optional(),
  originalDate: requiredIsoDateSchema("Original date").nullable().optional(),
  targetDate: requiredIsoDateSchema("Target date").nullable().optional(),
  targetStartTime: hhmmStartTimeSchema.nullable().optional(),
  duration: nullableAllowedDurationSchema,
  note: nullableTrimmedString(300, "Note"),
});

export const cancelDayUndoSchema = z.object({
  createdCancelIds: z.array(z.number().int().positive()).default([]),
  replacedReschedules: z.array(scheduleOverrideUndoRowSchema).default([]),
  deletedIrregulars: z.array(scheduleOverrideUndoRowSchema).default([]),
  createdAvailabilityOverrideId: z.number().int().positive().nullable().optional(),
});

const enrollmentOverrideSwitchSchema = z
  .object({
    kind: z.literal("switch"),
    studentId: z
      .number({ error: "Student is required." })
      .int()
      .positive("Student is required."),
    classId: z
      .number({ error: "Target class is required." })
      .int()
      .positive("Target class is required."),
    replacesClassId: z
      .number({ error: "Original class is required." })
      .int()
      .positive("Original class is required."),
    startDate: requiredIsoDateSchema("Start date"),
    endDate: requiredIsoDateSchema("End date"),
    note: nullableTrimmedString(300, "Note"),
  })
  .refine((data) => data.classId !== data.replacesClassId, {
    message: "Target class must be different from the class being replaced.",
  })
  .refine((data) => data.startDate <= data.endDate, {
    message: "End date must be on or after start date.",
  });

const enrollmentOverrideAddSchema = z
  .object({
    kind: z.literal("add"),
    studentId: z
      .number({ error: "Student is required." })
      .int()
      .positive("Student is required."),
    classId: z
      .number({ error: "Class is required." })
      .int()
      .positive("Class is required."),
    replacesClassId: z
      .number()
      .int()
      .positive()
      .nullable()
      .optional()
      .transform(() => null),
    startDate: requiredIsoDateSchema("Start date"),
    endDate: requiredIsoDateSchema("End date"),
    note: nullableTrimmedString(300, "Note"),
  })
  .refine((data) => data.startDate <= data.endDate, {
    message: "End date must be on or after start date.",
  });

const enrollmentOverridePauseSchema = z
  .object({
    kind: z.literal("pause"),
    studentId: z
      .number({ error: "Student is required." })
      .int()
      .positive("Student is required."),
    replacesClassId: z
      .number({ error: "Class to pause is required." })
      .int()
      .positive("Class to pause is required."),
    classId: z
      .number()
      .int()
      .positive()
      .nullable()
      .optional()
      .transform(() => null),
    startDate: requiredIsoDateSchema("Start date"),
    endDate: requiredIsoDateSchema("End date"),
    note: nullableTrimmedString(300, "Note"),
  })
  .refine((data) => data.startDate <= data.endDate, {
    message: "End date must be on or after start date.",
  });

export const enrollmentOverrideCreateSchema = z.discriminatedUnion("kind", [
  enrollmentOverrideSwitchSchema,
  enrollmentOverrideAddSchema,
  enrollmentOverridePauseSchema,
]);

export const enrollmentOverridePatchSchema = z
  .object({
    kind: z
      .enum(ENROLLMENT_OVERRIDE_KINDS, {
        error: "Kind must be switch, add, or pause.",
      })
      .optional(),
    classId: z.number().int().positive().nullable().optional(),
    replacesClassId: z.number().int().positive().nullable().optional(),
    startDate: requiredIsoDateSchema("Start date").optional(),
    endDate: requiredIsoDateSchema("End date").optional(),
    note: nullableTrimmedString(300, "Note"),
  })
  .refine(
    (data) =>
      data.kind !== undefined ||
      data.classId !== undefined ||
      data.replacesClassId !== undefined ||
      data.startDate !== undefined ||
      data.endDate !== undefined ||
      data.note !== undefined,
    { message: "Provide at least one field to update." }
  );

const calendarRosterAddSchema = z.object({
  action: z.literal("add"),
  studentId: z
    .number({ error: "Student is required." })
    .int("Student must be a whole number.")
    .positive("Student is required."),
  classId: z
    .number({ error: "Class is required." })
    .int("Class must be a whole number.")
    .positive("Class is required."),
  date: requiredIsoDateSchema("Date"),
  note: nullableTrimmedString(300, "Note"),
});

const calendarRosterRemoveSchema = z.object({
  action: z.literal("remove"),
  studentId: z
    .number({ error: "Student is required." })
    .int("Student must be a whole number.")
    .positive("Student is required."),
  classId: z
    .number({ error: "Class is required." })
    .int("Class must be a whole number.")
    .positive("Class is required."),
  date: requiredIsoDateSchema("Date"),
  note: nullableTrimmedString(300, "Note"),
});

const calendarRosterSwitchSchema = z
  .object({
    action: z.literal("switch"),
    studentId: z
      .number({ error: "Student is required." })
      .int("Student must be a whole number.")
      .positive("Student is required."),
    fromClassId: z
      .number({ error: "Source class is required." })
      .int("Source class must be a whole number.")
      .positive("Source class is required."),
    fromDate: requiredIsoDateSchema("Source date"),
    toClassId: z
      .number({ error: "Target class is required." })
      .int("Target class must be a whole number.")
      .positive("Target class is required."),
    toDate: requiredIsoDateSchema("Target date"),
    note: nullableTrimmedString(300, "Note"),
  })
  .refine(
    (data) => !(data.fromClassId === data.toClassId && data.fromDate === data.toDate),
    {
      message: "Target class and date must be different from the current class.",
    }
  );

export const calendarRosterActionSchema = z.discriminatedUnion("action", [
  calendarRosterAddSchema,
  calendarRosterRemoveSchema,
  calendarRosterSwitchSchema,
]);

const enrollmentOverrideSnapshotSchema = z
  .object({
    studentId: z.number().int().positive(),
    kind: z.enum(ENROLLMENT_OVERRIDE_KINDS),
    classId: z.number().int().positive().nullable(),
    replacesClassId: z.number().int().positive().nullable(),
    startDate: requiredIsoDateSchema("Start date"),
    endDate: requiredIsoDateSchema("End date"),
    note: nullableTrimmedString(300, "Note"),
  })
  .refine((data) => data.startDate <= data.endDate, {
    message: "End date must be on or after start date.",
  });

export const calendarRosterUndoSchema = z.object({
  createdIds: z.array(z.number().int().positive()).default([]),
  restoredRows: z.array(enrollmentOverrideSnapshotSchema).default([]),
});

export const approveIncomingPaymentSchema = z.object({
  householdId: z
    .number({ error: "Household is required." })
    .int()
    .positive("Household is required."),
  payerName: nullableTrimmedString(120, "Paid by"),
  source: z.enum(INCOMING_PAYMENT_SOURCES, {
    error: "Source must be paypal or zelle.",
  }),
  amount: z
    .number({ error: "Amount must be a number." })
    .finite("Amount must be a valid number.")
    .positive("Amount must be greater than 0.")
    .max(1000000, "Amount seems too large.")
    .transform((n) => Math.round(n * 100) / 100),
  datetime: isoDateTimeString("Date and time"),
  note: nullableTrimmedString(240, "Note"),
  rememberPayer: z.boolean().optional().default(true),
});

export const resendWebhookEnvelopeSchema = z.object({
  type: z.string(),
  created_at: z.string().optional(),
  data: z
    .object({
      email_id: z.string().min(1),
      from: z.string().optional(),
      to: z.array(z.string()).optional(),
      subject: z.string().optional(),
      created_at: z.string().optional(),
    })
    .passthrough(),
});
