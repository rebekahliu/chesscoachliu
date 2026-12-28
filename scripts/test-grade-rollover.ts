import assert from "node:assert/strict";
import { config } from "dotenv";
import { eq, inArray } from "drizzle-orm";
import { getDb, isDatabaseConfigured } from "../src/db";
import { gradeRollovers, students } from "../src/db/schema";
import {
  getIncrementedGrade,
  getPacificYear,
  incrementAllStudentGrades,
} from "../src/lib/grade-rollover";

config({ path: [".env.local", ".env"], quiet: true });

function testGetIncrementedGrade() {
  // Pre-K & TK -> K
  assert.equal(getIncrementedGrade("Pre-K"), "K");
  assert.equal(getIncrementedGrade("prek"), "K");
  assert.equal(getIncrementedGrade("Pre K"), "K");
  assert.equal(getIncrementedGrade("P"), "K");
  assert.equal(getIncrementedGrade("TK"), "K");
  assert.equal(getIncrementedGrade("Transitional Kindergarten"), "K");

  // K -> 1
  assert.equal(getIncrementedGrade("K"), "1");
  assert.equal(getIncrementedGrade("Kindergarten"), "1");

  // 1..11 -> 2..12
  for (let i = 1; i <= 11; i++) {
    assert.equal(getIncrementedGrade(String(i)), String(i + 1));
  }
  assert.equal(getIncrementedGrade("1st"), "2");
  assert.equal(getIncrementedGrade("Grade 4"), "5");
  assert.equal(getIncrementedGrade("8th grade"), "9");

  // 12 -> College
  assert.equal(getIncrementedGrade("12"), "College");
  assert.equal(getIncrementedGrade("12th"), "College");
  assert.equal(getIncrementedGrade("Grade 12"), "College");

  // Unchanged values
  assert.equal(getIncrementedGrade("College"), "College");
  assert.equal(getIncrementedGrade("Adult"), "Adult");
  assert.equal(getIncrementedGrade("Graduated"), "Graduated");
  assert.equal(getIncrementedGrade(null), null);
  assert.equal(getIncrementedGrade(undefined), null);
  assert.equal(getIncrementedGrade(""), "");
  assert.equal(getIncrementedGrade("0"), "0");
  assert.equal(getIncrementedGrade("13"), "13");
  assert.equal(getIncrementedGrade("Other"), "Other");

  console.log("PASS: getIncrementedGrade unit tests");
}

function testGetPacificYear() {
  assert.equal(getPacificYear(new Date("2026-08-31T07:00:00Z")), 2026);
  assert.equal(getPacificYear(new Date("2027-01-01T07:59:59Z")), 2026);
  assert.equal(getPacificYear(new Date("2027-01-01T08:00:00Z")), 2027);
  console.log("PASS: getPacificYear unit tests");
}

async function testDbIdempotency() {
  if (!isDatabaseConfigured()) {
    console.log("SKIP: DB idempotency test (DATABASE_URL not configured)");
    return;
  }

  const db = getDb();
  const testYear = 2099;
  const execA = "test-exec-2099-a";
  const execB = "test-exec-2099-b";

  const existingStudents = await db
    .select({ id: students.id, grade: students.grade })
    .from(students);

  const syntheticCases: Array<{
    name: string;
    isActive: boolean;
    grade: string | null;
    expected: string | null;
  }> = [
    { name: "__test_rollover_prek", isActive: true, grade: "Pre-K", expected: "K" },
    { name: "__test_rollover_tk", isActive: false, grade: "TK", expected: "K" },
    { name: "__test_rollover_k", isActive: true, grade: "K", expected: "1" },
    { name: "__test_rollover_4", isActive: false, grade: "4", expected: "5" },
    { name: "__test_rollover_11", isActive: true, grade: "11", expected: "12" },
    { name: "__test_rollover_12", isActive: false, grade: "12", expected: "College" },
    { name: "__test_rollover_college", isActive: true, grade: "College", expected: "College" },
    { name: "__test_rollover_adult", isActive: false, grade: "Adult", expected: "Adult" },
    { name: "__test_rollover_null", isActive: true, grade: null, expected: null },
  ];

  let insertedIds: number[] = [];

  try {
    await db
      .delete(gradeRollovers)
      .where(eq(gradeRollovers.rolloverYear, testYear));

    const inserted = await db
      .insert(students)
      .values(
        syntheticCases.map((c) => ({
          name: c.name,
          isActive: c.isActive,
          grade: c.grade,
        }))
      )
      .returning({ id: students.id, name: students.name });

    insertedIds = inserted.map((r) => r.id);
    const idByName = new Map(inserted.map((r) => [r.name, r.id]));

    // First run should increment all synthetic active and inactive students
    const first = await incrementAllStudentGrades({
      rolloverYear: testYear,
      executionId: execA,
    });
    assert.equal(first.skipped, false);
    assert.equal(first.rolloverYear, testYear);
    assert.ok(first.updatedCount >= 6);

    const afterFirst = await db
      .select({ id: students.id, name: students.name, grade: students.grade })
      .from(students)
      .where(inArray(students.id, insertedIds));
    const gradeAfterFirst = new Map(afterFirst.map((r) => [r.id, r.grade]));

    for (const c of syntheticCases) {
      const id = idByName.get(c.name);
      assert.ok(id !== undefined);
      assert.equal(
        gradeAfterFirst.get(id),
        c.expected,
        `Expected ${c.name} (${c.isActive ? "active" : "inactive"}) grade ${String(c.grade)} -> ${String(c.expected)}`
      );
    }

    // Duplicate executionId should skip without modifying grades
    const dupExec = await incrementAllStudentGrades({
      rolloverYear: testYear,
      executionId: execA,
    });
    assert.equal(dupExec.skipped, true);
    assert.equal(dupExec.reason, "already_ran");

    // Duplicate year with new executionId should skip without modifying grades
    const dupYear = await incrementAllStudentGrades({
      rolloverYear: testYear,
      executionId: execB,
    });
    assert.equal(dupYear.skipped, true);
    assert.equal(dupYear.reason, "already_ran");

    const afterDupes = await db
      .select({ id: students.id, grade: students.grade })
      .from(students)
      .where(inArray(students.id, insertedIds));
    const gradeAfterDupes = new Map(afterDupes.map((r) => [r.id, r.grade]));

    for (const c of syntheticCases) {
      const id = idByName.get(c.name)!;
      assert.equal(
        gradeAfterDupes.get(id),
        c.expected,
        `Grades must not change on duplicate run for ${c.name}`
      );
    }

    console.log("PASS: DB idempotency integration tests");
  } finally {
    if (insertedIds.length > 0) {
      await db.delete(students).where(inArray(students.id, insertedIds));
    }
    await db
      .delete(gradeRollovers)
      .where(eq(gradeRollovers.rolloverYear, testYear));

    // Restore pre-existing students' original grades
    for (const row of existingStudents) {
      await db
        .update(students)
        .set({ grade: row.grade })
        .where(eq(students.id, row.id));
    }
  }
}

async function main() {
  testGetIncrementedGrade();
  testGetPacificYear();
  await testDbIdempotency();
  process.exit(0);
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
