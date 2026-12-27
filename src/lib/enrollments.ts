import type {
  CalendarAwayStudentDto,
  CalendarScheduledStudentDto,
  EnrollmentOverrideDto,
  EnrollmentOverrideKind,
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
      });
    } else if (isBase && !removingOverride) {
      scheduledStudents.push({
        id: st.id,
        name: st.name,
        enrollmentSource: "regular",
        overrideId: null,
        replacedClassName: null,
      });
    } else if (isBase && removingOverride) {
      awayStudents.push({
        id: st.id,
        name: st.name,
        kind: removingOverride.kind === "switch" ? "switch" : "pause",
        targetClassName: removingOverride.className,
        overrideId: removingOverride.id,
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
