import assert from "node:assert/strict";
import {
  computeMonthlyBookkeeping,
  getEffectiveSessionRate,
  getTieredSessionRate,
} from "../src/lib/billing";
import { resolveWeekCalendar } from "../src/lib/calendar-engine";

// 1. 30-minute tiered rates across attendee counts
{
  const expected30: Array<[number, number]> = [
    [0, 0],
    [1, 45],
    [2, 35],
    [3, 30],
    [4, 30],
    [5, 25],
    [6, 25],
    [8, 25],
  ];
  for (const [count, expected] of expected30) {
    assert.equal(
      getTieredSessionRate(count, 30),
      expected,
      `30m rate for ${count} attendee(s) should be $${expected}`
    );
  }
  console.log("PASS: 30-minute tiered per-student rates");
}

// 2. 60-minute (and null/undefined) tiered rates across attendee counts
{
  const expected60: Array<[number, number]> = [
    [0, 0],
    [1, 80],
    [2, 45],
    [3, 40],
    [4, 35],
    [5, 35],
    [6, 30],
    [8, 30],
  ];
  for (const [count, expected] of expected60) {
    assert.equal(
      getTieredSessionRate(count, 60),
      expected,
      `60m rate for ${count} attendee(s) should be $${expected}`
    );
    assert.equal(
      getTieredSessionRate(count, null),
      expected,
      `null duration rate for ${count} attendee(s) should be $${expected}`
    );
    assert.equal(
      getTieredSessionRate(count, undefined),
      expected,
      `undefined duration rate for ${count} attendee(s) should be $${expected}`
    );
  }
  console.log("PASS: 60-minute and default tiered per-student rates");
}

// 3. Custom priceOverride takes precedence over both 30m and 60m auto rates
{
  assert.equal(getEffectiveSessionRate(1, 55, 30), 55);
  assert.equal(getEffectiveSessionRate(1, 55, 60), 55);
  assert.equal(getEffectiveSessionRate(1, 0, 30), 0);
  assert.equal(getEffectiveSessionRate(1, null, 30), 45);
  assert.equal(getEffectiveSessionRate(1, null, 60), 80);
  console.log("PASS: custom priceOverride precedence");
}

// 4. computeMonthlyBookkeeping charges 30-min sessions using the 30-min rate table
{
  const households = [{ id: 1, parentNames: ["Parent One"] }];
  const students = [
    { id: 1, name: "S1", isActive: true, householdId: 1 },
    { id: 2, name: "S2", isActive: true, householdId: 1 },
    { id: 3, name: "S3", isActive: true, householdId: 1 },
    { id: 4, name: "S4", isActive: true, householdId: 1 },
    { id: 5, name: "S5", isActive: true, householdId: 1 },
  ];
  const classes = [
    { id: 10, name: "Class 60", location: "online" as const, duration: 60 },
    { id: 20, name: "Class 30", location: "online" as const, duration: 30 },
  ];

  // Session 101: 60m class overridden to 30m, 1 student => $45
  // Session 102: 30m class, 2 students => 2 * $35 = $70
  // Session 103: 60m class overridden to 30m, 3 students => 3 * $30 = $90
  // Session 104: 30m class, 5 students => 5 * $25 = $125
  const result = computeMonthlyBookkeeping({
    selectedMonth: "2026-12",
    currentMonth: "2026-12",
    households,
    students,
    classes,
    sessions: [
      {
        id: 101,
        classId: 10,
        datetime: "2026-12-10T20:00:00Z",
        duration: 30,
        pricePerStudent: null,
      },
      {
        id: 102,
        classId: 20,
        datetime: "2026-12-11T20:00:00Z",
        duration: null,
        pricePerStudent: null,
      },
      {
        id: 103,
        classId: 10,
        datetime: "2026-12-12T20:00:00Z",
        duration: 30,
        pricePerStudent: null,
      },
      {
        id: 104,
        classId: 20,
        datetime: "2026-12-13T20:00:00Z",
        duration: null,
        pricePerStudent: null,
      },
    ],
    sessionAttendances: [
      { sessionId: 101, studentId: 1 },
      { sessionId: 102, studentId: 1 },
      { sessionId: 102, studentId: 2 },
      { sessionId: 103, studentId: 1 },
      { sessionId: 103, studentId: 2 },
      { sessionId: 103, studentId: 3 },
      { sessionId: 104, studentId: 1 },
      { sessionId: 104, studentId: 2 },
      { sessionId: 104, studentId: 3 },
      { sessionId: 104, studentId: 4 },
      { sessionId: 104, studentId: 5 },
    ],
    payments: [],
  });

  const hhRow = result.householdRows.find((r) => r.householdId === 1);
  assert.ok(hhRow, "household row should exist");
  assert.equal(hhRow.monthCharged, 45 + 70 + 90 + 125);
  assert.equal(result.kpis.earned, 45 + 70 + 90 + 125);

  const s101 = hhRow.sessions.find((s) => s.sessionId === 101);
  assert.ok(s101);
  assert.equal(s101.effectiveDuration, 30);
  assert.equal(s101.rate, 45);
  assert.equal(s101.isCustomDuration, true);

  const s102 = hhRow.sessions.find((s) => s.sessionId === 102);
  assert.ok(s102);
  assert.equal(s102.effectiveDuration, 30);
  assert.equal(s102.rate, 35);

  const s103 = hhRow.sessions.find((s) => s.sessionId === 103);
  assert.ok(s103);
  assert.equal(s103.effectiveDuration, 30);
  assert.equal(s103.rate, 30);

  const s104 = hhRow.sessions.find((s) => s.sessionId === 104);
  assert.ok(s104);
  assert.equal(s104.effectiveDuration, 30);
  assert.equal(s104.rate, 25);

  console.log("PASS: computeMonthlyBookkeeping 30-minute rate table");
}

// 5. resolveWeekCalendar reflects a 60m class logged as 30m and frees 16:30–17:00
{
  // 2026-12-21 is Monday (dayOfWeek = 1)
  const cal = resolveWeekCalendar({
    weekStart: "2026-12-20",
    todayDate: "2026-12-22",
    classes: [
      {
        id: 1,
        name: "Private A",
        type: "private",
        location: "online",
        capacity: 1,
        duration: 60,
        schedules: [{ id: 100, dayOfWeek: 1, startTime: "16:00" }],
        enrolledCount: 1,
        sessionCount: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    students: [{ id: 7, name: "Alice", isActive: true }],
    baseEnrollments: [{ studentId: 7, classId: 1 }],
    scheduleOverrides: [],
    availabilityRules: [
      { id: 1, dayOfWeek: 1, startTime: "16:00", endTime: "17:00" },
    ],
    availabilityOverrides: [],
    sessions: [
      {
        id: 500,
        classId: 1,
        classScheduleId: 100,
        scheduleOverrideId: null,
        datetime: "2026-12-22T00:00:00.000Z", // 2026-12-21 16:00 PST
        durationOverride: 30,
        effectiveDuration: 30,
        studentIds: [7],
        students: [{ id: 7, name: "Alice" }],
        pricePerStudentOverride: null,
        effectiveRatePerStudent: 45,
      },
    ],
  });

  const monday = cal.days.find((d) => d.date === "2026-12-21");
  assert.ok(monday, "Monday should exist");
  assert.equal(monday.events.length, 1);
  const ev = monday.events[0];
  assert.equal(ev.duration, 30);
  assert.equal(ev.startMin, 16 * 60);
  assert.equal(ev.endMin, 16 * 60 + 30);
  assert.equal(ev.loggedSession?.effectiveDuration, 30);
  assert.equal(ev.loggedSession?.effectiveRatePerStudent, 45);
  assert.equal(monday.availableSlots.length, 1);
  assert.equal(monday.availableSlots[0].startTime, "16:30");
  assert.equal(monday.availableSlots[0].endTime, "17:00");
  console.log("PASS: resolveWeekCalendar updates event to 30m and frees 16:30-17:00");
}

// 6. Reverse check: 30m class logged as 60m updates event to 60m and consumes 16:30–17:00
{
  const cal = resolveWeekCalendar({
    weekStart: "2026-12-20",
    todayDate: "2026-12-22",
    classes: [
      {
        id: 2,
        name: "Private B",
        type: "private",
        location: "online",
        capacity: 1,
        duration: 30,
        schedules: [{ id: 200, dayOfWeek: 1, startTime: "16:00" }],
        enrolledCount: 1,
        sessionCount: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    students: [{ id: 8, name: "Bob", isActive: true }],
    baseEnrollments: [{ studentId: 8, classId: 2 }],
    scheduleOverrides: [],
    availabilityRules: [
      { id: 1, dayOfWeek: 1, startTime: "16:00", endTime: "17:00" },
    ],
    availabilityOverrides: [],
    sessions: [
      {
        id: 501,
        classId: 2,
        classScheduleId: 200,
        scheduleOverrideId: null,
        datetime: "2026-12-22T00:00:00.000Z", // 2026-12-21 16:00 PST
        durationOverride: 60,
        effectiveDuration: 60,
        studentIds: [8],
        students: [{ id: 8, name: "Bob" }],
        pricePerStudentOverride: null,
        effectiveRatePerStudent: 80,
      },
    ],
  });

  const monday = cal.days.find((d) => d.date === "2026-12-21");
  assert.ok(monday, "Monday should exist");
  assert.equal(monday.events.length, 1);
  const ev = monday.events[0];
  assert.equal(ev.duration, 60);
  assert.equal(ev.startMin, 16 * 60);
  assert.equal(ev.endMin, 17 * 60);
  assert.equal(ev.loggedSession?.effectiveDuration, 60);
  assert.equal(ev.loggedSession?.effectiveRatePerStudent, 80);
  assert.equal(monday.availableSlots.length, 0);
  console.log("PASS: resolveWeekCalendar updates event to 60m and consumes 16:30-17:00");
}

// 7. Logged session overrides scheduled start time, title, and duration
{
  const cal = resolveWeekCalendar({
    weekStart: "2026-12-20",
    todayDate: "2026-12-22",
    classes: [
      {
        id: 3,
        name: "Original Group",
        type: "general",
        location: "online",
        capacity: 6,
        duration: 60,
        schedules: [{ id: 300, dayOfWeek: 1, startTime: "16:00" }],
        enrolledCount: 2,
        sessionCount: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    students: [{ id: 9, name: "Cara", isActive: true }],
    baseEnrollments: [{ studentId: 9, classId: 3 }],
    scheduleOverrides: [],
    availabilityRules: [
      { id: 1, dayOfWeek: 1, startTime: "16:00", endTime: "17:30" },
    ],
    availabilityOverrides: [],
    sessions: [
      {
        id: 600,
        classId: 3,
        classScheduleId: 300,
        scheduleOverrideId: null,
        title: "Actual Logged Title",
        datetime: "2026-12-22T00:30:00.000Z", // 2026-12-21 16:30 PST (shifted +30m)
        durationOverride: 30,
        effectiveDuration: 30,
        studentIds: [9],
        students: [{ id: 9, name: "Cara" }],
        pricePerStudentOverride: null,
        effectiveRatePerStudent: 45,
      },
    ],
  });

  const monday = cal.days.find((d) => d.date === "2026-12-21");
  assert.ok(monday);
  assert.equal(monday.events.length, 1);
  const ev = monday.events[0];
  assert.equal(ev.title, "Actual Logged Title");
  assert.equal(ev.startTime, "16:30");
  assert.equal(ev.duration, 30);
  assert.equal(ev.startMin, 16 * 60 + 30);
  assert.equal(ev.endMin, 17 * 60);
  assert.deepEqual(
    monday.availableSlots.map((s) => `${s.startTime}-${s.endTime}`),
    ["16:00-16:30", "17:00-17:30"]
  );
  console.log("PASS: logged session overrides scheduled start time, title, duration & free slots");
}

// 8. Logged session moved to another day in the same week (Tier 1 override link) moves event & frees original slot
{
  const cal = resolveWeekCalendar({
    weekStart: "2026-12-20",
    todayDate: "2026-12-23",
    classes: [
      {
        id: 4,
        name: "Monday Class",
        type: "general",
        location: "online",
        capacity: 4,
        duration: 60,
        schedules: [{ id: 400, dayOfWeek: 1, startTime: "16:00" }],
        enrolledCount: 1,
        sessionCount: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    students: [{ id: 10, name: "Dan", isActive: true }],
    baseEnrollments: [{ studentId: 10, classId: 4 }],
    scheduleOverrides: [
      {
        id: 77,
        seriesId: null,
        kind: "reschedule",
        classId: 4,
        classScheduleId: 400,
        studentId: null,
        title: null,
        location: null,
        originalDate: "2026-12-21",
        targetDate: "2026-12-21",
        targetStartTime: "16:00",
        duration: 60,
        note: null,
      },
    ],
    availabilityRules: [
      { id: 1, dayOfWeek: 1, startTime: "16:00", endTime: "17:00" },
      { id: 2, dayOfWeek: 2, startTime: "15:00", endTime: "16:00" },
    ],
    availabilityOverrides: [],
    sessions: [
      {
        id: 601,
        classId: 4,
        classScheduleId: 400,
        scheduleOverrideId: 77,
        datetime: "2026-12-22T23:00:00.000Z", // 2026-12-22 (Tue) 15:00 PST
        durationOverride: 30,
        effectiveDuration: 30,
        studentIds: [10],
        students: [{ id: 10, name: "Dan" }],
        pricePerStudentOverride: null,
        effectiveRatePerStudent: 45,
      },
    ],
  });

  const monday = cal.days.find((d) => d.date === "2026-12-21");
  const tuesday = cal.days.find((d) => d.date === "2026-12-22");
  assert.ok(monday && tuesday);
  assert.equal(monday.events.length, 0);
  assert.deepEqual(
    monday.availableSlots.map((s) => `${s.startTime}-${s.endTime}`),
    ["16:00-17:00"]
  );
  assert.equal(tuesday.events.length, 1);
  assert.equal(tuesday.events[0].startTime, "15:00");
  assert.equal(tuesday.events[0].duration, 30);
  assert.equal(tuesday.events[0].loggedSession?.id, 601);
  assert.deepEqual(
    tuesday.availableSlots.map((s) => `${s.startTime}-${s.endTime}`),
    ["15:30-16:00"]
  );
  console.log("PASS: logged session moved across days in same week updates both days");
}

// 9. Unmatched logged session (no recurring slot) still renders at its logged date/time/duration
{
  const cal = resolveWeekCalendar({
    weekStart: "2026-12-20",
    todayDate: "2026-12-24",
    classes: [],
    students: [{ id: 11, name: "Eve", isActive: true }],
    baseEnrollments: [],
    scheduleOverrides: [],
    availabilityRules: [
      { id: 1, dayOfWeek: 3, startTime: "18:00", endTime: "19:00" },
    ],
    availabilityOverrides: [],
    sessions: [
      {
        id: 602,
        classId: null,
        classScheduleId: null,
        scheduleOverrideId: null,
        title: "One-off Makeup",
        datetime: "2026-12-24T02:00:00.000Z", // 2026-12-23 (Wed) 18:00 PST
        durationOverride: 30,
        effectiveDuration: 30,
        studentIds: [11],
        students: [{ id: 11, name: "Eve" }],
        pricePerStudentOverride: null,
        effectiveRatePerStudent: 45,
      },
    ],
  });

  const wednesday = cal.days.find((d) => d.date === "2026-12-23");
  assert.ok(wednesday);
  assert.equal(wednesday.events.length, 1);
  const ev = wednesday.events[0];
  assert.equal(ev.key, "logged-602");
  assert.equal(ev.title, "One-off Makeup");
  assert.equal(ev.startTime, "18:00");
  assert.equal(ev.duration, 30);
  assert.equal(ev.capacity, null);
  assert.deepEqual(ev.scheduledStudents, []);
  assert.equal(ev.loggedSession?.effectiveRatePerStudent, 45);
  assert.deepEqual(
    wednesday.availableSlots.map((s) => `${s.startTime}-${s.endTime}`),
    ["18:30-19:00"]
  );
  console.log("PASS: unmatched logged session renders on calendar at logged date/time/duration");
}

// 10. Deleted class session preserves saved className, title, logged duration (30m on a 60m class), and 30m rate in billing
{
  const result = computeMonthlyBookkeeping({
    selectedMonth: "2026-12",
    currentMonth: "2026-12",
    households: [{ id: 1, parentNames: ["Parent One"] }],
    students: [{ id: 1, name: "S1", isActive: true, householdId: 1 }],
    classes: [],
    sessions: [
      {
        id: 700,
        classId: null,
        className: "Tuesday 60m Group",
        title: "Tuesday 60m Group",
        datetime: "2026-12-15T20:00:00Z",
        duration: 30,
        pricePerStudent: null,
      },
    ],
    sessionAttendances: [{ sessionId: 700, studentId: 1 }],
    payments: [],
  });

  const hhRow = result.householdRows.find((r) => r.householdId === 1);
  assert.ok(hhRow, "household row should exist");
  assert.equal(hhRow.monthCharged, 45);
  assert.equal(result.kpis.earned, 45);
  const s700 = hhRow.sessions.find((s) => s.sessionId === 700);
  assert.ok(s700);
  assert.equal(s700.className, "Tuesday 60m Group");
  assert.equal(s700.effectiveDuration, 30);
  assert.equal(s700.rate, 45);
  console.log("PASS: deleted class session preserves className, 30m duration, and 30m rate in billing");
}

// 11. Deleted class session renders on calendar with saved className, title, 30m duration, and frees remaining 30m slot
{
  const cal = resolveWeekCalendar({
    weekStart: "2026-12-20",
    todayDate: "2026-12-24",
    classes: [],
    students: [{ id: 12, name: "Frank", isActive: true }],
    baseEnrollments: [],
    scheduleOverrides: [],
    availabilityRules: [
      { id: 1, dayOfWeek: 2, startTime: "16:00", endTime: "17:00" },
    ],
    availabilityOverrides: [],
    sessions: [
      {
        id: 701,
        classId: null,
        className: "Tuesday 60m Group",
        classScheduleId: null,
        scheduleOverrideId: null,
        title: "Tuesday 60m Group",
        datetime: "2026-12-23T00:00:00.000Z", // 2026-12-22 (Tue) 16:00 PST
        durationOverride: 30,
        effectiveDuration: 30,
        studentIds: [12],
        students: [{ id: 12, name: "Frank" }],
        pricePerStudentOverride: null,
        effectiveRatePerStudent: 45,
      },
    ],
  });

  const tuesday = cal.days.find((d) => d.date === "2026-12-22");
  assert.ok(tuesday);
  assert.equal(tuesday.events.length, 1);
  const ev = tuesday.events[0];
  assert.equal(ev.title, "Tuesday 60m Group");
  assert.equal(ev.className, "Tuesday 60m Group");
  assert.equal(ev.duration, 30);
  assert.equal(ev.loggedSession?.className, "Tuesday 60m Group");
  assert.equal(ev.loggedSession?.effectiveDuration, 30);
  assert.equal(ev.loggedSession?.effectiveRatePerStudent, 45);
  assert.deepEqual(
    tuesday.availableSlots.map((s) => `${s.startTime}-${s.endTime}`),
    ["16:30-17:00"]
  );
  console.log("PASS: deleted class session renders on calendar with saved className, title, 30m duration, and frees slot");
}
