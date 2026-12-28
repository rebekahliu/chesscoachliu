import { addDaysToIsoDate, formatIsoDateShort } from "./pacific-time";
import type {
  CalendarAwayStudentDto,
  CalendarScheduledStudentDto,
  EnrollmentOverrideDto,
  EnrollmentOverrideKind,
  EnrollmentOverrideSnapshotDto,
} from "./types";

export function isDateInRange(
  date: string,
  startDate: string,
  endDate: string
): boolean {
  return startDate <= date && date <= endDate;
}

export function dateRangesOverlap(
  aStart: string,
  aEnd: string,
  bStart: string,
  bEnd: string
): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

export function getEnrollmentOverrideStatus(
  override: Pick<EnrollmentOverrideDto, "startDate" | "endDate">,
  todayIso: string
): "active" | "upcoming" | "past" {
  if (override.endDate < todayIso) return "past";
  if (override.startDate > todayIso) return "upcoming";
  return "active";
}

export interface ResolvedStudentClasses {
  effectiveClassIds: number[];
  tempClassIds: number[];
  activeOverrides: EnrollmentOverrideDto[];
}

export function resolveStudentClassesOnDate(
  baseClassIds: Iterable<number>,
  studentOverrides: EnrollmentOverrideDto[],
  date: string
): ResolvedStudentClasses {
  const effective = new Set<number>(baseClassIds);
  const baseSet = new Set<number>(effective);
  const activeOverrides = studentOverrides.filter((o) =>
    isDateInRange(date, o.startDate, o.endDate)
  );

  for (const ov of activeOverrides) {
    if (ov.replacesClassId !== null) {
      effective.delete(ov.replacesClassId);
    }
  }

  const tempSet = new Set<number>();
  for (const ov of activeOverrides) {
    if (ov.classId !== null) {
      effective.add(ov.classId);
      if (ov.kind === "add" || ov.kind === "switch") {
        if (!baseSet.has(ov.classId) || ov.replacesClassId !== null) {
          tempSet.add(ov.classId);
        }
      }
    }
  }

  return {
    effectiveClassIds: Array.from(effective),
    tempClassIds: Array.from(tempSet),
    activeOverrides,
  };
}

export interface ResolvedClassRoster {
  scheduledStudents: CalendarScheduledStudentDto[];
  awayStudents: CalendarAwayStudentDto[];
}

export function resolveClassRosterOnDate(
  classId: number,
  date: string,
  activeStudents: { id: number; name: string }[],
  baseClassIdsByStudent: Map<number, number[]>,
  overridesByStudent: Map<number, EnrollmentOverrideDto[]>
): ResolvedClassRoster {
  const scheduledStudents: CalendarScheduledStudentDto[] = [];
  const awayStudents: CalendarAwayStudentDto[] = [];

  for (const st of activeStudents) {
    const baseIds = baseClassIdsByStudent.get(st.id) ?? [];
    const isBase = baseIds.includes(classId);
    const stOverrides = (overridesByStudent.get(st.id) ?? []).filter((o) =>
      isDateInRange(date, o.startDate, o.endDate)
    );

    const addingOverride = stOverrides.find((o) => o.classId === classId);
    const removingOverride = stOverrides.find(
      (o) => o.replacesClassId === classId
    );

    if (addingOverride) {
      scheduledStudents.push({
        id: st.id,
        name: st.name,
        enrollmentSource:
          addingOverride.kind === "switch" ? "temp_switch" : "temp_add",
        overrideId: addingOverride.id,
        replacedClassName: addingOverride.replacesClassName,
        overrideNote: addingOverride.note ?? null,
        overrideStartDate: addingOverride.startDate,
        overrideEndDate: addingOverride.endDate,
      });
    } else if (isBase && !removingOverride) {
      scheduledStudents.push({
        id: st.id,
        name: st.name,
        enrollmentSource: "regular",
        overrideId: null,
        replacedClassName: null,
        overrideNote: null,
        overrideStartDate: null,
        overrideEndDate: null,
      });
    } else if (isBase && removingOverride) {
      awayStudents.push({
        id: st.id,
        name: st.name,
        kind: removingOverride.kind === "switch" ? "switch" : "pause",
        targetClassName: removingOverride.className,
        overrideId: removingOverride.id,
        overrideNote: removingOverride.note ?? null,
        overrideStartDate: removingOverride.startDate,
        overrideEndDate: removingOverride.endDate,
      });
    }
  }

  scheduledStudents.sort((a, b) => a.name.localeCompare(b.name));
  awayStudents.sort((a, b) => a.name.localeCompare(b.name));

  return { scheduledStudents, awayStudents };
}

export interface EnrollmentOverrideCandidate {
  kind: EnrollmentOverrideKind;
  classId: number | null;
  replacesClassId: number | null;
  startDate: string;
  endDate: string;
}

export function findEnrollmentOverrideConflict(
  candidate: EnrollmentOverrideCandidate,
  existingOverrides: Pick<
    EnrollmentOverrideDto,
    "id" | "kind" | "classId" | "replacesClassId" | "startDate" | "endDate"
  >[],
  excludeId?: number
): string | null {
  for (const ex of existingOverrides) {
    if (excludeId !== undefined && ex.id === excludeId) continue;
    if (
      !dateRangesOverlap(
        candidate.startDate,
        candidate.endDate,
        ex.startDate,
        ex.endDate
      )
    ) {
      continue;
    }

    if (
      candidate.replacesClassId !== null &&
      ex.replacesClassId !== null &&
      candidate.replacesClassId === ex.replacesClassId
    ) {
      return `Overlaps an existing scheduled change (${ex.startDate} to ${ex.endDate}) affecting the same class.`;
    }

    if (
      candidate.classId !== null &&
      ex.classId !== null &&
      candidate.classId === ex.classId
    ) {
      return `Overlaps an existing scheduled change (${ex.startDate} to ${ex.endDate}) adding the same class.`;
    }

    if (
      (candidate.classId !== null &&
        ex.replacesClassId !== null &&
        candidate.classId === ex.replacesClassId) ||
      (candidate.replacesClassId !== null &&
        ex.classId !== null &&
        candidate.replacesClassId === ex.classId)
    ) {
      return `Conflicts with an existing scheduled change (${ex.startDate} to ${ex.endDate}) that both adds and removes the same class.`;
    }
  }

  return null;
}

export function splitOverrideAroundDate(
  ov: EnrollmentOverrideSnapshotDto,
  date: string
): EnrollmentOverrideSnapshotDto[] {
  if (!isDateInRange(date, ov.startDate, ov.endDate)) {
    return [{ ...ov }];
  }

  const segments: EnrollmentOverrideSnapshotDto[] = [];
  if (ov.startDate < date) {
    segments.push({
      ...ov,
      endDate: addDaysToIsoDate(date, -1),
    });
  }
  if (date < ov.endDate) {
    segments.push({
      ...ov,
      startDate: addDaysToIsoDate(date, 1),
    });
  }
  return segments;
}

export interface ExistingEnrollmentOverrideRecord
  extends EnrollmentOverrideSnapshotDto {
  id: number;
}

export type SingleDateRosterActionInput =
  | {
      action: "add";
      studentId: number;
      classId: number;
      date: string;
      note?: string | null;
    }
  | {
      action: "remove";
      studentId: number;
      classId: number;
      date: string;
      note?: string | null;
    }
  | {
      action: "switch";
      studentId: number;
      fromClassId: number;
      fromDate: string;
      toClassId: number;
      toDate: string;
      fromClassName?: string | null;
      toClassName?: string | null;
      note?: string | null;
    };

export interface SingleDateRosterMutationPlan {
  deleteIds: number[];
  insertRows: EnrollmentOverrideSnapshotDto[];
  deletedSnapshots: EnrollmentOverrideSnapshotDto[];
  summary: "added" | "restored" | "removed" | "switched";
}

export type SingleDateRosterPlanResult =
  | { ok: true; plan: SingleDateRosterMutationPlan }
  | { ok: false; status: 400 | 409; error: string };

interface WorkingOverrideEntry {
  id: number | null;
  row: EnrollmentOverrideSnapshotDto;
}

export function planSingleDateRosterChange(
  input: SingleDateRosterActionInput,
  baseClassIds: Iterable<number>,
  existingOverrides: ExistingEnrollmentOverrideRecord[]
): SingleDateRosterPlanResult {
  const baseSet = new Set<number>(baseClassIds);
  const working: WorkingOverrideEntry[] = existingOverrides
    .filter((ov) => ov.studentId === input.studentId)
    .map((ov) => ({
      id: ov.id,
      row: {
        studentId: ov.studentId,
        kind: ov.kind,
        classId: ov.classId,
        replacesClassId: ov.replacesClassId,
        startDate: ov.startDate,
        endDate: ov.endDate,
        note: ov.note ?? null,
      },
    }));

  const deleteIds: number[] = [];
  const deletedSnapshots: EnrollmentOverrideSnapshotDto[] = [];

  const findActiveAddingIdx = (classId: number, date: string): number =>
    working.findIndex(
      (entry) =>
        isDateInRange(date, entry.row.startDate, entry.row.endDate) &&
        entry.row.classId === classId
    );

  const findActiveRemovingIdx = (classId: number, date: string): number =>
    working.findIndex(
      (entry) =>
        isDateInRange(date, entry.row.startDate, entry.row.endDate) &&
        entry.row.replacesClassId === classId
    );

  const isScheduledOnDate = (classId: number, date: string): boolean => {
    if (findActiveAddingIdx(classId, date) !== -1) return true;
    return baseSet.has(classId) && findActiveRemovingIdx(classId, date) === -1;
  };

  const exciseEntryOnDate = (entryIndex: number, date: string) => {
    const [removed] = working.splice(entryIndex, 1);
    if (!removed) return;
    if (removed.id !== null) {
      deleteIds.push(removed.id);
      deletedSnapshots.push({ ...removed.row });
    }
    const segments = splitOverrideAroundDate(removed.row, date);
    for (const seg of segments) {
      working.push({ id: null, row: seg });
    }
  };

  let summary: SingleDateRosterMutationPlan["summary"];
  const explicitNote = input.note?.trim() ? input.note.trim() : null;

  if (input.action === "add") {
    if (isScheduledOnDate(input.classId, input.date)) {
      return {
        ok: false,
        status: 409,
        error: "Student is already scheduled for this class on this date.",
      };
    }

    const removingIdx = findActiveRemovingIdx(input.classId, input.date);
    if (removingIdx !== -1) {
      exciseEntryOnDate(removingIdx, input.date);
      if (!baseSet.has(input.classId)) {
        working.push({
          id: null,
          row: {
            studentId: input.studentId,
            kind: "add",
            classId: input.classId,
            replacesClassId: null,
            startDate: input.date,
            endDate: input.date,
            note: explicitNote,
          },
        });
      }
      summary = "restored";
    } else {
      working.push({
        id: null,
        row: {
          studentId: input.studentId,
          kind: "add",
          classId: input.classId,
          replacesClassId: null,
          startDate: input.date,
          endDate: input.date,
          note: explicitNote,
        },
      });
      summary = "added";
    }
  } else if (input.action === "remove") {
    if (!isScheduledOnDate(input.classId, input.date)) {
      return {
        ok: false,
        status: 409,
        error: "Student is not scheduled for this class on this date.",
      };
    }

    const addingIdx = findActiveAddingIdx(input.classId, input.date);
    if (addingIdx !== -1) {
      exciseEntryOnDate(addingIdx, input.date);
      if (baseSet.has(input.classId)) {
        working.push({
          id: null,
          row: {
            studentId: input.studentId,
            kind: "pause",
            classId: null,
            replacesClassId: input.classId,
            startDate: input.date,
            endDate: input.date,
            note: explicitNote,
          },
        });
      }
    } else {
      working.push({
        id: null,
        row: {
          studentId: input.studentId,
          kind: "pause",
          classId: null,
          replacesClassId: input.classId,
          startDate: input.date,
          endDate: input.date,
          note: explicitNote,
        },
      });
    }
    summary = "removed";
  } else {
    const {
      studentId,
      fromClassId,
      fromDate,
      toClassId,
      toDate,
      fromClassName,
      toClassName,
    } = input;

    if (fromClassId === toClassId && fromDate === toDate) {
      return {
        ok: false,
        status: 400,
        error:
          "Target class and date must be different from the current class.",
      };
    }

    if (!isScheduledOnDate(fromClassId, fromDate)) {
      return {
        ok: false,
        status: 409,
        error: "Student is not scheduled for the source class on this date.",
      };
    }

    if (isScheduledOnDate(toClassId, toDate)) {
      return {
        ok: false,
        status: 409,
        error: "Student is already scheduled for the target class on that date.",
      };
    }

    const fromAddingIdx = findActiveAddingIdx(fromClassId, fromDate);
    const toRemovingIdx = findActiveRemovingIdx(toClassId, toDate);

    // Fast path: same-day regular -> non-base with no conflicting target override
    if (
      fromDate === toDate &&
      fromAddingIdx === -1 &&
      baseSet.has(fromClassId) &&
      !baseSet.has(toClassId) &&
      toRemovingIdx === -1
    ) {
      working.push({
        id: null,
        row: {
          studentId,
          kind: "switch",
          classId: toClassId,
          replacesClassId: fromClassId,
          startDate: fromDate,
          endDate: fromDate,
          note: explicitNote,
        },
      });
    } else {
      const pauseNote =
        explicitNote ??
        (fromDate !== toDate && toClassName
          ? `Switched to ${toClassName} (${formatIsoDateShort(toDate)})`
          : null);
      const addNote =
        explicitNote ??
        (fromDate !== toDate && fromClassName
          ? `Switched from ${fromClassName} (${formatIsoDateShort(fromDate)})`
          : null);

      let skipTargetAdd = false;

      // Step A: remove from source class on fromDate
      if (fromAddingIdx !== -1) {
        const origRow = working[fromAddingIdx].row;
        const origKind = origRow.kind;
        const origReplaces = origRow.replacesClassId;
        exciseEntryOnDate(fromAddingIdx, fromDate);

        if (origKind === "switch" && origReplaces !== null) {
          if (fromDate === toDate && toClassId === origReplaces) {
            if (!baseSet.has(origReplaces)) {
              working.push({
                id: null,
                row: {
                  studentId,
                  kind: "add",
                  classId: origReplaces,
                  replacesClassId: null,
                  startDate: fromDate,
                  endDate: fromDate,
                  note: explicitNote,
                },
              });
            }
            skipTargetAdd = true;
          } else if (
            fromDate === toDate &&
            !baseSet.has(toClassId) &&
            findActiveRemovingIdx(toClassId, toDate) === -1
          ) {
            working.push({
              id: null,
              row: {
                studentId,
                kind: "switch",
                classId: toClassId,
                replacesClassId: origReplaces,
                startDate: fromDate,
                endDate: fromDate,
                note: explicitNote,
              },
            });
            skipTargetAdd = true;
          } else {
            working.push({
              id: null,
              row: {
                studentId,
                kind: "pause",
                classId: null,
                replacesClassId: origReplaces,
                startDate: fromDate,
                endDate: fromDate,
                note: pauseNote,
              },
            });
          }
        }

        if (baseSet.has(fromClassId)) {
          working.push({
            id: null,
            row: {
              studentId,
              kind: "pause",
              classId: null,
              replacesClassId: fromClassId,
              startDate: fromDate,
              endDate: fromDate,
              note: pauseNote,
            },
          });
        }
      } else {
        working.push({
          id: null,
          row: {
            studentId,
            kind: "pause",
            classId: null,
            replacesClassId: fromClassId,
            startDate: fromDate,
            endDate: fromDate,
            note: pauseNote,
          },
        });
      }

      // Step B: add to target class on toDate
      if (!skipTargetAdd) {
        const targetRemovingIdx = findActiveRemovingIdx(toClassId, toDate);
        if (targetRemovingIdx !== -1) {
          exciseEntryOnDate(targetRemovingIdx, toDate);
          if (!baseSet.has(toClassId)) {
            working.push({
              id: null,
              row: {
                studentId,
                kind: "add",
                classId: toClassId,
                replacesClassId: null,
                startDate: toDate,
                endDate: toDate,
                note: addNote,
              },
            });
          }
        } else if (!baseSet.has(toClassId)) {
          working.push({
            id: null,
            row: {
              studentId,
              kind: "add",
              classId: toClassId,
              replacesClassId: null,
              startDate: toDate,
              endDate: toDate,
              note: addNote,
            },
          });
        }
      }
    }

    summary = "switched";
  }

  // Final safety check: verify zero conflicts in the resulting override set
  const checkedRows: Pick<
    EnrollmentOverrideDto,
    "id" | "kind" | "classId" | "replacesClassId" | "startDate" | "endDate"
  >[] = [];
  for (let i = 0; i < working.length; i++) {
    const candidate = working[i].row;
    const conflict = findEnrollmentOverrideConflict(candidate, checkedRows);
    if (conflict) {
      return { ok: false, status: 409, error: conflict };
    }
    checkedRows.push({
      id: i + 1,
      kind: candidate.kind,
      classId: candidate.classId,
      replacesClassId: candidate.replacesClassId,
      startDate: candidate.startDate,
      endDate: candidate.endDate,
    });
  }

  const insertRows = working
    .filter((entry) => entry.id === null)
    .map((entry) => entry.row);

  return {
    ok: true,
    plan: {
      deleteIds,
      insertRows,
      deletedSnapshots,
      summary,
    },
  };
}
