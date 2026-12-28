import assert from "node:assert/strict";
import {
  planSingleDateRosterChange,
  resolveClassRosterOnDate,
  splitOverrideAroundDate,
  type ExistingEnrollmentOverrideRecord,
} from "../src/lib/enrollments";
import type {
  EnrollmentOverrideDto,
  EnrollmentOverrideSnapshotDto,
} from "../src/lib/types";

const CLASS_NAMES = new Map<number, string>([
  [1, "Monday Group"],
  [2, "Tuesday Group"],
  [3, "Thursday Group"],
  [4, "Saturday Lab"],
]);

function toOverrideDtos(
  records: ExistingEnrollmentOverrideRecord[]
): EnrollmentOverrideDto[] {
  return records.map((r) => ({
    id: r.id,
    studentId: r.studentId,
    kind: r.kind,
    classId: r.classId,
    className: r.classId !== null ? (CLASS_NAMES.get(r.classId) ?? null) : null,
    replacesClassId: r.replacesClassId,
    replacesClassName:
      r.replacesClassId !== null
        ? (CLASS_NAMES.get(r.replacesClassId) ?? null)
        : null,
    startDate: r.startDate,
    endDate: r.endDate,
    note: r.note,
    createdAt: "2026-12-01T00:00:00.000Z",
  }));
}

function applyPlan(
  records: ExistingEnrollmentOverrideRecord[],
  deleteIds: number[],
  insertRows: EnrollmentOverrideSnapshotDto[],
  nextIdStart = 100
): {
  nextRecords: ExistingEnrollmentOverrideRecord[];
  createdIds: number[];
} {
  const deleteSet = new Set(deleteIds);
  const kept = records.filter((r) => !deleteSet.has(r.id));
  const createdIds: number[] = [];
  let nextId = nextIdStart;
  const inserted: ExistingEnrollmentOverrideRecord[] = insertRows.map((row) => {
    const id = nextId++;
    createdIds.push(id);
    return { id, ...row };
  });
  return { nextRecords: [...kept, ...inserted], createdIds };
}

function applyUndo(
  records: ExistingEnrollmentOverrideRecord[],
  createdIds: number[],
  restoredRows: EnrollmentOverrideSnapshotDto[],
  nextIdStart = 500
): ExistingEnrollmentOverrideRecord[] {
  const createdSet = new Set(createdIds);
  const kept = records.filter((r) => !createdSet.has(r.id));
  let nextId = nextIdStart;
  const restored: ExistingEnrollmentOverrideRecord[] = restoredRows.map(
    (row) => ({
      id: nextId++,
      ...row,
    })
  );
  return [...kept, ...restored];
}

function normalizeSnapshot(
  records: ExistingEnrollmentOverrideRecord[]
): EnrollmentOverrideSnapshotDto[] {
  return records
    .map((r) => ({
      studentId: r.studentId,
      kind: r.kind,
      classId: r.classId,
      replacesClassId: r.replacesClassId,
      startDate: r.startDate,
      endDate: r.endDate,
      note: r.note ?? null,
    }))
    .sort((a, b) =>
      JSON.stringify(a).localeCompare(JSON.stringify(b))
    );
}

function resolveRoster(
  classId: number,
  date: string,
  baseClassIds: number[],
  records: ExistingEnrollmentOverrideRecord[]
) {
  const baseMap = new Map<number, number[]>([[1, baseClassIds]]);
  const ovMap = new Map<number, EnrollmentOverrideDto[]>([
    [1, toOverrideDtos(records)],
  ]);
  return resolveClassRosterOnDate(
    classId,
    date,
    [{ id: 1, name: "Alice" }],
    baseMap,
    ovMap
  );
}

function assertUndoRoundTrip(
  before: ExistingEnrollmentOverrideRecord[],
  after: ExistingEnrollmentOverrideRecord[],
  createdIds: number[],
  deletedSnapshots: EnrollmentOverrideSnapshotDto[],
  label: string
) {
  const undone = applyUndo(after, createdIds, deletedSnapshots);
  assert.deepEqual(
    normalizeSnapshot(undone),
    normalizeSnapshot(before),
    `Undo round-trip failed for: ${label}`
  );
}

// 1. splitOverrideAroundDate
{
  const base: EnrollmentOverrideSnapshotDto = {
    studentId: 1,
    kind: "pause",
    classId: null,
    replacesClassId: 2,
    startDate: "2026-12-10",
    endDate: "2026-12-14",
    note: "Vacation",
  };

  // Exact single-day delete
  assert.deepEqual(
    splitOverrideAroundDate(
      { ...base, startDate: "2026-12-10", endDate: "2026-12-10" },
      "2026-12-10"
    ),
    []
  );

  // Trim start
  assert.deepEqual(splitOverrideAroundDate(base, "2026-12-10"), [
    { ...base, startDate: "2026-12-11", endDate: "2026-12-14" },
  ]);

  // Trim end
  assert.deepEqual(splitOverrideAroundDate(base, "2026-12-14"), [
    { ...base, startDate: "2026-12-10", endDate: "2026-12-13" },
  ]);

  // Middle split
  assert.deepEqual(splitOverrideAroundDate(base, "2026-12-12"), [
    { ...base, startDate: "2026-12-10", endDate: "2026-12-11" },
    { ...base, startDate: "2026-12-13", endDate: "2026-12-14" },
  ]);

  // Out-of-range no-op
  assert.deepEqual(splitOverrideAroundDate(base, "2026-12-20"), [base]);
  console.log("PASS: splitOverrideAroundDate handles all range positions");
}

// 2. Single-date add (affects target date only) + undo
{
  const initial: ExistingEnrollmentOverrideRecord[] = [];
  const res = planSingleDateRosterChange(
    { action: "add", studentId: 1, classId: 3, date: "2026-12-10" },
    [2],
    initial
  );
  assert.equal(res.ok, true);
  assert.equal(res.plan.summary, "added");
  assert.equal(res.plan.deleteIds.length, 0);
  assert.equal(res.plan.insertRows.length, 1);

  const { nextRecords, createdIds } = applyPlan(
    initial,
    res.plan.deleteIds,
    res.plan.insertRows
  );
  assert.equal(
    resolveRoster(3, "2026-12-10", [2], nextRecords).scheduledStudents[0]
      ?.enrollmentSource,
    "temp_add"
  );
  assert.equal(
    resolveRoster(3, "2026-12-09", [2], nextRecords).scheduledStudents.length,
    0
  );
  assert.equal(
    resolveRoster(3, "2026-12-11", [2], nextRecords).scheduledStudents.length,
    0
  );
  assertUndoRoundTrip(
    initial,
    nextRecords,
    createdIds,
    res.plan.deletedSnapshots,
    "single-date add"
  );
  console.log("PASS: single-date add affects only target date and undoes cleanly");
}

// 3. Single-date remove of regular student + undo
{
  const initial: ExistingEnrollmentOverrideRecord[] = [];
  const res = planSingleDateRosterChange(
    { action: "remove", studentId: 1, classId: 2, date: "2026-12-08" },
    [2],
    initial
  );
  assert.equal(res.ok, true);
  assert.equal(res.plan.summary, "removed");

  const { nextRecords, createdIds } = applyPlan(
    initial,
    res.plan.deleteIds,
    res.plan.insertRows
  );
  const onDate = resolveRoster(2, "2026-12-08", [2], nextRecords);
  assert.equal(onDate.scheduledStudents.length, 0);
  assert.equal(onDate.awayStudents.length, 1);
  assert.equal(onDate.awayStudents[0]?.kind, "pause");

  // Next week unaffected
  assert.equal(
    resolveRoster(2, "2026-12-15", [2], nextRecords).scheduledStudents.length,
    1
  );
  assertUndoRoundTrip(
    initial,
    nextRecords,
    createdIds,
    res.plan.deletedSnapshots,
    "single-date remove regular"
  );
  console.log("PASS: single-date remove creates 1-day pause and leaves other dates intact");
}

// 4. Single-date restore of 1-day pause & middle day of multi-day pause + undo
{
  const oneDayPause: ExistingEnrollmentOverrideRecord[] = [
    {
      id: 10,
      studentId: 1,
      kind: "pause",
      classId: null,
      replacesClassId: 2,
      startDate: "2026-12-08",
      endDate: "2026-12-08",
      note: "Sick",
    },
  ];
  const r1 = planSingleDateRosterChange(
    { action: "add", studentId: 1, classId: 2, date: "2026-12-08" },
    [2],
    oneDayPause
  );
  assert.equal(r1.ok, true);
  assert.equal(r1.plan.summary, "restored");
  assert.deepEqual(r1.plan.deleteIds, [10]);
  assert.equal(r1.plan.insertRows.length, 0);
  const a1 = applyPlan(oneDayPause, r1.plan.deleteIds, r1.plan.insertRows);
  assert.equal(
    resolveRoster(2, "2026-12-08", [2], a1.nextRecords).scheduledStudents
      .length,
    1
  );
  assertUndoRoundTrip(
    oneDayPause,
    a1.nextRecords,
    a1.createdIds,
    r1.plan.deletedSnapshots,
    "restore 1-day pause"
  );

  const multiDayPause: ExistingEnrollmentOverrideRecord[] = [
    {
      id: 11,
      studentId: 1,
      kind: "pause",
      classId: null,
      replacesClassId: 2,
      startDate: "2026-12-01",
      endDate: "2026-12-31",
      note: "Travel",
    },
  ];
  const r2 = planSingleDateRosterChange(
    { action: "add", studentId: 1, classId: 2, date: "2026-12-15" },
    [2],
    multiDayPause
  );
  assert.equal(r2.ok, true);
  assert.equal(r2.plan.summary, "restored");
  assert.deepEqual(r2.plan.deleteIds, [11]);
  assert.equal(r2.plan.insertRows.length, 2);
  const a2 = applyPlan(multiDayPause, r2.plan.deleteIds, r2.plan.insertRows);
  assert.equal(
    resolveRoster(2, "2026-12-14", [2], a2.nextRecords).awayStudents.length,
    1
  );
  assert.equal(
    resolveRoster(2, "2026-12-15", [2], a2.nextRecords).scheduledStudents
      .length,
    1
  );
  assert.equal(
    resolveRoster(2, "2026-12-16", [2], a2.nextRecords).awayStudents.length,
    1
  );
  assertUndoRoundTrip(
    multiDayPause,
    a2.nextRecords,
    a2.createdIds,
    r2.plan.deletedSnapshots,
    "restore middle day of multi-day pause"
  );
  console.log("PASS: restore handles 1-day pause deletion and multi-day pause splitting");
}

// 5. Single-date remove of temp_add (multi-day split) and temp_switch (returns to original)
{
  const multiAdd: ExistingEnrollmentOverrideRecord[] = [
    {
      id: 20,
      studentId: 1,
      kind: "add",
      classId: 3,
      replacesClassId: null,
      startDate: "2026-12-01",
      endDate: "2026-12-15",
      note: "Extra practice",
    },
  ];
  const ra = planSingleDateRosterChange(
    { action: "remove", studentId: 1, classId: 3, date: "2026-12-08" },
    [2],
    multiAdd
  );
  assert.equal(ra.ok, true);
  const aa = applyPlan(multiAdd, ra.plan.deleteIds, ra.plan.insertRows);
  assert.equal(
    resolveRoster(3, "2026-12-07", [2], aa.nextRecords).scheduledStudents
      .length,
    1
  );
  assert.equal(
    resolveRoster(3, "2026-12-08", [2], aa.nextRecords).scheduledStudents
      .length,
    0
  );
  assert.equal(
    resolveRoster(3, "2026-12-09", [2], aa.nextRecords).scheduledStudents
      .length,
    1
  );
  assertUndoRoundTrip(
    multiAdd,
    aa.nextRecords,
    aa.createdIds,
    ra.plan.deletedSnapshots,
    "remove middle day of temp_add"
  );

  const tempSwitch: ExistingEnrollmentOverrideRecord[] = [
    {
      id: 21,
      studentId: 1,
      kind: "switch",
      classId: 3,
      replacesClassId: 2,
      startDate: "2026-12-08",
      endDate: "2026-12-08",
      note: "Same-day swap",
    },
  ];
  const rs = planSingleDateRosterChange(
    { action: "remove", studentId: 1, classId: 3, date: "2026-12-08" },
    [2],
    tempSwitch
  );
  assert.equal(rs.ok, true);
  const as = applyPlan(tempSwitch, rs.plan.deleteIds, rs.plan.insertRows);
  assert.equal(
    resolveRoster(3, "2026-12-08", [2], as.nextRecords).scheduledStudents
      .length,
    0
  );
  assert.equal(
    resolveRoster(2, "2026-12-08", [2], as.nextRecords).scheduledStudents[0]
      ?.enrollmentSource,
    "regular"
  );
  assertUndoRoundTrip(
    tempSwitch,
    as.nextRecords,
    as.createdIds,
    rs.plan.deletedSnapshots,
    "remove temp_switch"
  );
  console.log("PASS: removing temp_add splits range and removing temp_switch returns student to original class");
}

// 6. Same-day switch creates single 1-day switch override + undo
{
  const initial: ExistingEnrollmentOverrideRecord[] = [];
  const res = planSingleDateRosterChange(
    {
      action: "switch",
      studentId: 1,
      fromClassId: 2,
      fromDate: "2026-12-08",
      toClassId: 3,
      toDate: "2026-12-08",
      fromClassName: "Tuesday Group",
      toClassName: "Thursday Group",
    },
    [2],
    initial
  );
  assert.equal(res.ok, true);
  assert.equal(res.plan.summary, "switched");
  assert.equal(res.plan.insertRows.length, 1);
  assert.equal(res.plan.insertRows[0]?.kind, "switch");

  const applied = applyPlan(initial, res.plan.deleteIds, res.plan.insertRows);
  const srcRoster = resolveRoster(2, "2026-12-08", [2], applied.nextRecords);
  const tgtRoster = resolveRoster(3, "2026-12-08", [2], applied.nextRecords);
  assert.equal(srcRoster.awayStudents[0]?.kind, "switch");
  assert.equal(srcRoster.awayStudents[0]?.targetClassName, "Thursday Group");
  assert.equal(tgtRoster.scheduledStudents[0]?.enrollmentSource, "temp_switch");
  assert.equal(tgtRoster.scheduledStudents[0]?.replacedClassName, "Tuesday Group");
  assertUndoRoundTrip(
    initial,
    applied.nextRecords,
    applied.createdIds,
    res.plan.deletedSnapshots,
    "same-day switch"
  );
  console.log("PASS: same-day switch emits single 1-day switch override");
}

// 7. Cross-day switch creates atomic 1-day pause + 1-day add + undo
{
  const initial: ExistingEnrollmentOverrideRecord[] = [];
  const res = planSingleDateRosterChange(
    {
      action: "switch",
      studentId: 1,
      fromClassId: 2,
      fromDate: "2026-12-08",
      toClassId: 3,
      toDate: "2026-12-10",
      fromClassName: "Tuesday Group",
      toClassName: "Thursday Group",
    },
    [2],
    initial
  );
  assert.equal(res.ok, true);
  assert.equal(res.plan.summary, "switched");
  assert.equal(res.plan.insertRows.length, 2);

  const applied = applyPlan(initial, res.plan.deleteIds, res.plan.insertRows);
  const tueSrc = resolveRoster(2, "2026-12-08", [2], applied.nextRecords);
  const wedSrc = resolveRoster(2, "2026-12-09", [2], applied.nextRecords);
  const thuSrc = resolveRoster(2, "2026-12-10", [2], applied.nextRecords);
  const thuTgt = resolveRoster(3, "2026-12-10", [2], applied.nextRecords);
  const tueTgt = resolveRoster(3, "2026-12-08", [2], applied.nextRecords);

  assert.equal(tueSrc.scheduledStudents.length, 0);
  assert.equal(tueSrc.awayStudents[0]?.overrideNote, "Switched to Thursday Group (Dec 10)");
  assert.equal(wedSrc.scheduledStudents.length, 1);
  assert.equal(thuSrc.scheduledStudents.length, 1);
  assert.equal(tueTgt.scheduledStudents.length, 0);
  assert.equal(thuTgt.scheduledStudents[0]?.enrollmentSource, "temp_add");
  assert.equal(thuTgt.scheduledStudents[0]?.overrideNote, "Switched from Tuesday Group (Dec 8)");

  assertUndoRoundTrip(
    initial,
    applied.nextRecords,
    applied.createdIds,
    res.plan.deletedSnapshots,
    "cross-day switch"
  );
  console.log("PASS: cross-day switch creates atomic 1-day pause and 1-day add with notes");
}

// 8. Switching existing temp_add / temp_switch and into a paused target
{
  // Switch temp_add on Tue -> Class 4 on Thu
  const tempAdd: ExistingEnrollmentOverrideRecord[] = [
    {
      id: 30,
      studentId: 1,
      kind: "add",
      classId: 3,
      replacesClassId: null,
      startDate: "2026-12-08",
      endDate: "2026-12-08",
      note: null,
    },
  ];
  const sw1 = planSingleDateRosterChange(
    {
      action: "switch",
      studentId: 1,
      fromClassId: 3,
      fromDate: "2026-12-08",
      toClassId: 4,
      toDate: "2026-12-12",
      fromClassName: "Thursday Group",
      toClassName: "Saturday Lab",
    },
    [2],
    tempAdd
  );
  assert.equal(sw1.ok, true);
  const aSw1 = applyPlan(tempAdd, sw1.plan.deleteIds, sw1.plan.insertRows);
  assert.equal(
    resolveRoster(3, "2026-12-08", [2], aSw1.nextRecords).scheduledStudents
      .length,
    0
  );
  assert.equal(
    resolveRoster(4, "2026-12-12", [2], aSw1.nextRecords).scheduledStudents
      .length,
    1
  );
  assertUndoRoundTrip(
    tempAdd,
    aSw1.nextRecords,
    aSw1.createdIds,
    sw1.plan.deletedSnapshots,
    "switch temp_add"
  );

  // Switch temp_switch on Tue (was replacing Class 2 with Class 3) -> Class 4 on Thu
  const tempSw: ExistingEnrollmentOverrideRecord[] = [
    {
      id: 31,
      studentId: 1,
      kind: "switch",
      classId: 3,
      replacesClassId: 2,
      startDate: "2026-12-08",
      endDate: "2026-12-08",
      note: null,
    },
  ];
  const sw2 = planSingleDateRosterChange(
    {
      action: "switch",
      studentId: 1,
      fromClassId: 3,
      fromDate: "2026-12-08",
      toClassId: 4,
      toDate: "2026-12-12",
      fromClassName: "Thursday Group",
      toClassName: "Saturday Lab",
    },
    [2],
    tempSw
  );
  assert.equal(sw2.ok, true);
  const aSw2 = applyPlan(tempSw, sw2.plan.deleteIds, sw2.plan.insertRows);
  assert.equal(
    resolveRoster(3, "2026-12-08", [2], aSw2.nextRecords).scheduledStudents
      .length,
    0
  );
  // Student stays away from Class 2 on Tue!
  assert.equal(
    resolveRoster(2, "2026-12-08", [2], aSw2.nextRecords).awayStudents.length,
    1
  );
  assert.equal(
    resolveRoster(4, "2026-12-12", [2], aSw2.nextRecords).scheduledStudents
      .length,
    1
  );
  assertUndoRoundTrip(
    tempSw,
    aSw2.nextRecords,
    aSw2.createdIds,
    sw2.plan.deletedSnapshots,
    "switch temp_switch cross-day"
  );

  // Switch Class 1 (Tue) -> Class 2 (Thu) when student is already paused from Class 2 on Thu
  const targetPaused: ExistingEnrollmentOverrideRecord[] = [
    {
      id: 32,
      studentId: 1,
      kind: "pause",
      classId: null,
      replacesClassId: 2,
      startDate: "2026-12-10",
      endDate: "2026-12-10",
      note: "Conflict",
    },
  ];
  const sw3 = planSingleDateRosterChange(
    {
      action: "switch",
      studentId: 1,
      fromClassId: 1,
      fromDate: "2026-12-08",
      toClassId: 2,
      toDate: "2026-12-10",
      fromClassName: "Monday Group",
      toClassName: "Tuesday Group",
    },
    [1, 2],
    targetPaused
  );
  assert.equal(sw3.ok, true);
  const aSw3 = applyPlan(targetPaused, sw3.plan.deleteIds, sw3.plan.insertRows);
  assert.equal(
    resolveRoster(1, "2026-12-08", [1, 2], aSw3.nextRecords).awayStudents
      .length,
    1
  );
  assert.equal(
    resolveRoster(2, "2026-12-10", [1, 2], aSw3.nextRecords).scheduledStudents
      .length,
    1
  );
  assertUndoRoundTrip(
    targetPaused,
    aSw3.nextRecords,
    aSw3.createdIds,
    sw3.plan.deletedSnapshots,
    "switch into paused target"
  );
  console.log("PASS: switching existing temp_add/temp_switch and into paused target compose cleanly");
}

// 9. Rejections (400 / 409)
{
  // Duplicate add on regular enrollment
  const dup = planSingleDateRosterChange(
    { action: "add", studentId: 1, classId: 2, date: "2026-12-08" },
    [2],
    []
  );
  assert.equal(dup.ok, false);
  assert.equal(dup.status, 409);

  // Remove non-scheduled student
  const rem = planSingleDateRosterChange(
    { action: "remove", studentId: 1, classId: 3, date: "2026-12-08" },
    [2],
    []
  );
  assert.equal(rem.ok, false);
  assert.equal(rem.status, 409);

  // Switch same class & same date
  const same = planSingleDateRosterChange(
    {
      action: "switch",
      studentId: 1,
      fromClassId: 2,
      fromDate: "2026-12-08",
      toClassId: 2,
      toDate: "2026-12-08",
    },
    [2],
    []
  );
  assert.equal(same.ok, false);
  assert.equal(same.status, 400);

  // Switch into already-scheduled class
  const alreadyIn = planSingleDateRosterChange(
    {
      action: "switch",
      studentId: 1,
      fromClassId: 1,
      fromDate: "2026-12-08",
      toClassId: 2,
      toDate: "2026-12-08",
    },
    [1, 2],
    []
  );
  assert.equal(alreadyIn.ok, false);
  assert.equal(alreadyIn.status, 409);

  console.log("PASS: invalid and conflicting actions return expected 400/409 errors");
}
