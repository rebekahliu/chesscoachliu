import { eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { gradeRollovers, students } from "@/db/schema";
import { getTodayPacificDate } from "./pacific-time";

const NUMERIC_GRADE_REGEX =
  /^(?:grade\s*)?(\d{1,2})(?:st|nd|rd|th)?(?:\s*grade)?$/;

export function getIncrementedGrade(
  grade: string | null | undefined
): string | null {
  if (grade === null || grade === undefined) {
    return null;
  }

  const trimmed = grade.trim();
  if (!trimmed) {
    return grade;
  }

  const norm = trimmed.toLowerCase();
  if (
    norm === "pre-k" ||
    norm === "prek" ||
    norm === "pre k" ||
    norm === "p"
  ) {
    return "K";
  }

  if (norm === "tk" || norm === "transitional kindergarten") {
    return "K";
  }

  if (norm === "k" || norm === "kindergarten") {
    return "1";
  }

  const match = norm.match(NUMERIC_GRADE_REGEX);
  if (match) {
    const n = Number(match[1]);
    if (n >= 1 && n <= 11) {
      return String(n + 1);
    }
    if (n === 12) {
      return "College";
    }
    return grade;
  }

  return grade;
}

export function getPacificYear(date: Date = new Date()): number {
  const isoDate = getTodayPacificDate(date);
  return Number(isoDate.slice(0, 4));
}

export interface GradeRolloverResult {
  rolloverYear: number;
  skipped: boolean;
  reason?: "already_ran";
  totalStudents: number;
  updatedCount: number;
  unchangedCount: number;
}

export async function incrementAllStudentGrades(options?: {
  executionId?: string;
  scheduledAt?: Date;
  rolloverYear?: number;
}): Promise<GradeRolloverResult> {
  const rolloverYear =
    options?.rolloverYear ?? getPacificYear(options?.scheduledAt ?? new Date());

  return getDb().transaction(async (tx) => {
    const inserted = await tx
      .insert(gradeRollovers)
      .values({
        rolloverYear,
        executionId: options?.executionId ?? null,
      })
      .onConflictDoNothing()
      .returning({ id: gradeRollovers.id });

    if (inserted.length === 0) {
      return {
        rolloverYear,
        skipped: true,
        reason: "already_ran",
        totalStudents: 0,
        updatedCount: 0,
        unchangedCount: 0,
      };
    }

    const allStudents = await tx
      .select({ id: students.id, grade: students.grade })
      .from(students);

    const updatesByGrade = new Map<string, number[]>();
    let updatedCount = 0;
    let unchangedCount = 0;

    for (const student of allStudents) {
      const nextGrade = getIncrementedGrade(student.grade);
      if (nextGrade !== student.grade && nextGrade !== null) {
        const ids = updatesByGrade.get(nextGrade);
        if (ids) {
          ids.push(student.id);
        } else {
          updatesByGrade.set(nextGrade, [student.id]);
        }
        updatedCount++;
      } else {
        unchangedCount++;
      }
    }

    for (const [nextGrade, studentIds] of updatesByGrade) {
      await tx
        .update(students)
        .set({ grade: nextGrade })
        .where(inArray(students.id, studentIds));
    }

    await tx
      .update(gradeRollovers)
      .set({ updatedCount, unchangedCount })
      .where(eq(gradeRollovers.id, inserted[0].id));

    return {
      rolloverYear,
      skipped: false,
      totalStudents: allStudents.length,
      updatedCount,
      unchangedCount,
    };
  });
}
