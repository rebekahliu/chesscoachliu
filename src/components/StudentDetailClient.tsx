"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import CityField, { resolveCanonicalCity } from "@/components/CityField";
import {
  formatShortYearMonthLabel,
  formatYearMonthLabel,
  getBalanceStatus,
  getCurrentYearMonthKey,
  shiftYearMonthKey,
  toYearMonthKey,
} from "@/lib/billing";
import {
  getEnrollmentOverrideStatus,
  isDateInRange,
} from "@/lib/enrollments";
import {
  computeAge,
  formatClassSchedulesSummary,
  formatCompactRelativeAge,
  formatCurrency,
  formatDateOnly,
  formatDateTime,
  formatGenderLabel,
  formatPacificDateTime,
  formatProvisionalTag,
  formatShortSyncError,
  formatSupplementMonth,
  getRatingRecencyTier,
  getSyncFreshnessTier,
  localDateTimeInputToIso,
  toLocalDateTimeInputValue,
} from "@/lib/format";
import {
  addDaysToIsoDate,
  getCurrentPacificTime,
} from "@/lib/pacific-time";
import {
  PAYMENT_SOURCES,
  RATING_SOURCES,
  STANDING_TYPE_SUGGESTIONS,
  STUDENT_GRADE_SUGGESTIONS,
  type EnrollmentOverrideDto,
  type EnrollmentOverrideKind,
  type PaymentSource,
  type RatingDto,
  type RatingSource,
  type RatingSyncResultDto,
  type StudentDetailDto,
  type StudentGender,
} from "@/lib/types";

type RatingFilter = "all" | RatingSource;

function formatRatingSourceOptionLabel(source: RatingSource): string {
  if (source === "USCF") return "USCF Live";
  if (source === "chess.com") return "chess.com Rapid";
  return source;
}

function computeRatingDeltas(ratings: RatingDto[]): Map<number, number | null> {
  const deltas = new Map<number, number | null>();
  const bySource = new Map<RatingSource, RatingDto[]>();
  for (const r of ratings) {
    const list = bySource.get(r.source) ?? [];
    list.push(r);
    bySource.set(r.source, list);
  }
  for (const [source, list] of bySource.entries()) {
    const sorted = [...list].sort((a, b) => {
      if (source === "USCF Official") {
        const suppCmp = (b.supplementDate ?? "").localeCompare(
          a.supplementDate ?? ""
        );
        if (suppCmp !== 0) return suppCmp;
      }
      const timeCmp = Date.parse(b.recordedAt) - Date.parse(a.recordedAt);
      if (timeCmp !== 0) return timeCmp;
      return b.id - a.id;
    });
    for (let i = 0; i < sorted.length; i++) {
      const curr = sorted[i];
      const prev = sorted[i + 1];
      deltas.set(curr.id, prev ? curr.rating - prev.rating : null);
    }
  }
  return deltas;
}

export default function StudentDetailClient({
  student,
  renderedAt,
}: {
  student: StudentDetailDto;
  renderedAt: string;
}) {
  const router = useRouter();
  const age = computeAge(student.birthday);
  const nowMs = Date.parse(renderedAt);

  // Edit profile state
  const [editingProfile, setEditingProfile] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [profileForm, setProfileForm] = useState({
    name: student.name,
    gender: (student.gender ?? "") as StudentGender | "",
    isActive: student.isActive,
    uscfId: student.uscfId ?? "",
    chessComId: student.chessComId ?? "",
    startDate: student.startDate ?? "",
    startingRating:
      student.startingRating !== null ? String(student.startingRating) : "",
    birthday: student.birthday ?? "",
    grade: student.grade ?? "",
    city: student.city ?? "",
    classIds: student.baseClassIds,
  });

  // Scheduled class change (enrollment override) modal state
  const [overrideModalOpen, setOverrideModalOpen] = useState(false);
  const [editingOverrideId, setEditingOverrideId] = useState<number | null>(
    null
  );
  const [overrideKind, setOverrideKind] =
    useState<EnrollmentOverrideKind>("switch");
  const [overrideReplacesClassId, setOverrideReplacesClassId] = useState("");
  const [overrideClassId, setOverrideClassId] = useState("");
  const [overrideStartDate, setOverrideStartDate] = useState("");
  const [overrideEndDate, setOverrideEndDate] = useState("");
  const [overrideNote, setOverrideNote] = useState("");
  const [overrideError, setOverrideError] = useState<string | null>(null);
  const [savingOverride, setSavingOverride] = useState(false);
  const [deletingOverrideId, setDeletingOverrideId] = useState<number | null>(
    null
  );
  const [showPastOverrides, setShowPastOverrides] = useState(false);

  // Direct add/remove regular class state
  const [addClassModalOpen, setAddClassModalOpen] = useState(false);
  const [addClassId, setAddClassId] = useState("");
  const [addingClass, setAddingClass] = useState(false);
  const [addClassError, setAddClassError] = useState<string | null>(null);
  const [removingClassId, setRemovingClassId] = useState<number | null>(null);

  const availableClassesToAdd = useMemo(
    () =>
      student.allClasses
        .filter((c) => !student.baseClassIds.includes(c.id))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [student.allClasses, student.baseClassIds]
  );

  // Rating form state
  const [ratingFilter, setRatingFilter] = useState<RatingFilter>("all");
  const [ratingSource, setRatingSource] = useState<RatingSource>("USCF");
  const [ratingValue, setRatingValue] = useState("");
  const [ratingSupplementDate, setRatingSupplementDate] = useState("");
  const [ratingIsProvisional, setRatingIsProvisional] = useState(false);
  const [ratingProvisionalGames, setRatingProvisionalGames] = useState("");
  const [syncingRatings, setSyncingRatings] = useState(false);
  const [syncMessage, setSyncMessage] = useState<{
    tone: "ok" | "err";
    text: string;
  } | null>(null);

  // Standing form state
  const [standingType, setStandingType] = useState<string>(
    STANDING_TYPE_SUGGESTIONS[0]
  );
  const [standingRanking, setStandingRanking] = useState("");
  const [standingDateTime, setStandingDateTime] = useState(() =>
    toLocalDateTimeInputValue()
  );

  // Quick payment form state
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentPayerName, setPaymentPayerName] = useState(() =>
    student.household && student.household.parentNames.length === 1
      ? student.household.parentNames[0]
      : ""
  );
  const [paymentSource, setPaymentSource] = useState<PaymentSource>(() =>
    student.household && student.household.parentNames.length === 0
      ? "cash"
      : "zelle"
  );
  const [paymentDateTime, setPaymentDateTime] = useState(() =>
    toLocalDateTimeInputValue()
  );
  const [paymentNote, setPaymentNote] = useState("");

  // Household management state
  const [householdMode, setHouseholdMode] = useState<
    "view" | "create" | "link" | "edit_parents"
  >("view");
  const [parentNameInputs, setParentNameInputs] = useState<string[]>([""]);
  const [linkHouseholdId, setLinkHouseholdId] = useState<string>("");
  const [householdBusy, setHouseholdBusy] = useState(false);
  const [householdError, setHouseholdError] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const currentMonthKey = getCurrentYearMonthKey(new Date(renderedAt));
  const [attendanceMode, setAttendanceMode] = useState<"month" | "all">(
    "month"
  );
  const [selectedAttendanceMonth, setSelectedAttendanceMonth] =
    useState<string>(currentMonthKey);

  const {
    maxAttendanceMonth,
    visibleSessions,
    earlierMonthWithSessions,
  } = useMemo(() => {
    const withMonth = student.sessions.map((sess) => ({
      sess,
      monthKey: toYearMonthKey(sess.datetime),
    }));
    let maxMonth = currentMonthKey;
    for (const item of withMonth) {
      if (item.monthKey > maxMonth) {
        maxMonth = item.monthKey;
      }
    }
    const visible =
      attendanceMode === "all"
        ? student.sessions
        : withMonth
            .filter((item) => item.monthKey === selectedAttendanceMonth)
            .map((item) => item.sess);

    let earlier: string | null = null;
    for (const item of withMonth) {
      if (
        item.monthKey < selectedAttendanceMonth &&
        (earlier === null || item.monthKey > earlier)
      ) {
        earlier = item.monthKey;
      }
    }

    return {
      maxAttendanceMonth: maxMonth,
      visibleSessions: visible,
      earlierMonthWithSessions: earlier,
    };
  }, [student.sessions, currentMonthKey, attendanceMode, selectedAttendanceMonth]);

  const todayIso = getCurrentPacificTime(new Date(renderedAt)).date;
  const latestUscfCurrent =
    student.ratings.find((r) => r.source === "USCF") ?? null;
  const activeOfficials = student.ratings
    .filter(
      (r) =>
        r.source === "USCF Official" &&
        (r.supplementDate === null || r.supplementDate <= todayIso)
    )
    .sort((a, b) =>
      (b.supplementDate ?? "").localeCompare(a.supplementDate ?? "")
    );
  const latestUscfOfficial = activeOfficials[0] ?? null;
  const upcomingOfficials = student.ratings
    .filter(
      (r) =>
        r.source === "USCF Official" &&
        r.supplementDate !== null &&
        r.supplementDate > todayIso
    )
    .sort((a, b) =>
      (a.supplementDate ?? "").localeCompare(b.supplementDate ?? "")
    );
  const upcomingUscfOfficial = upcomingOfficials[0] ?? null;
  const latestChessComSnapshot =
    student.ratings.find((r) => r.source === "chess.com") ?? null;
  const latestChessCom = latestChessComSnapshot?.rating ?? null;
  const ratingDeltas = computeRatingDeltas(student.ratings);

  function openEditProfile() {
    setError(null);
    setProfileForm({
      name: student.name,
      gender: student.gender ?? "",
      isActive: student.isActive,
      uscfId: student.uscfId ?? "",
      chessComId: student.chessComId ?? "",
      startDate: student.startDate ?? "",
      startingRating:
        student.startingRating !== null ? String(student.startingRating) : "",
      birthday: student.birthday ?? "",
      grade: student.grade ?? "",
      city: student.city ?? "",
      classIds: [...student.baseClassIds],
    });
    setEditingProfile(true);
  }

  function getNextMonthRange(baseDateIso: string): {
    startDate: string;
    endDate: string;
  } {
    const [yStr, mStr] = baseDateIso.split("-");
    const year = Number(yStr);
    const month = Number(mStr); // 1..12
    const nextStart = new Date(Date.UTC(year, month, 1));
    const nextEnd = new Date(Date.UTC(year, month + 1, 0));
    const fmt = (d: Date) =>
      `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(
        d.getUTCDate()
      ).padStart(2, "0")}`;
    return { startDate: fmt(nextStart), endDate: fmt(nextEnd) };
  }

  function formatOverrideDateRange(startDate: string, endDate: string): string {
    if (startDate === endDate) return formatDateOnly(startDate);
    return `${formatDateOnly(startDate)} – ${formatDateOnly(endDate)}`;
  }

  function openCreateOverrideModal() {
    setOverrideError(null);
    setEditingOverrideId(null);
    const defaultKind: EnrollmentOverrideKind =
      student.baseClassIds.length > 0 && student.allClasses.length > 1
        ? "switch"
        : "add";
    const defaultFrom =
      student.baseClassIds[0] !== undefined
        ? String(student.baseClassIds[0])
        : student.allClasses[0]
          ? String(student.allClasses[0].id)
          : "";
    const defaultToCandidate =
      defaultKind === "switch"
        ? student.allClasses.find((c) => String(c.id) !== defaultFrom)
        : student.allClasses.find((c) => !student.baseClassIds.includes(c.id)) ??
          student.allClasses[0];
    const nextMonth = getNextMonthRange(todayIso);

    setOverrideKind(defaultKind);
    setOverrideReplacesClassId(defaultKind === "add" ? "" : defaultFrom);
    setOverrideClassId(defaultToCandidate ? String(defaultToCandidate.id) : "");
    setOverrideStartDate(nextMonth.startDate);
    setOverrideEndDate(nextMonth.endDate);
    setOverrideNote("");
    setOverrideModalOpen(true);
  }

  function openEditOverrideModal(ov: EnrollmentOverrideDto) {
    setOverrideError(null);
    setEditingOverrideId(ov.id);
    setOverrideKind(ov.kind);
    setOverrideReplacesClassId(
      ov.replacesClassId !== null ? String(ov.replacesClassId) : ""
    );
    setOverrideClassId(ov.classId !== null ? String(ov.classId) : "");
    setOverrideStartDate(ov.startDate);
    setOverrideEndDate(ov.endDate);
    setOverrideNote(ov.note ?? "");
    setOverrideModalOpen(true);
  }

  function handleOverrideKindChange(nextKind: EnrollmentOverrideKind) {
    setOverrideError(null);
    setOverrideKind(nextKind);
    if (nextKind === "switch") {
      const fromId =
        overrideReplacesClassId ||
        (student.baseClassIds[0] !== undefined
          ? String(student.baseClassIds[0])
          : student.allClasses[0]
            ? String(student.allClasses[0].id)
            : "");
      setOverrideReplacesClassId(fromId);
      if (!overrideClassId || overrideClassId === fromId) {
        const alt = student.allClasses.find((c) => String(c.id) !== fromId);
        setOverrideClassId(alt ? String(alt.id) : "");
      }
    } else if (nextKind === "add") {
      if (!overrideClassId) {
        const alt =
          student.allClasses.find((c) => !student.baseClassIds.includes(c.id)) ??
          student.allClasses[0];
        setOverrideClassId(alt ? String(alt.id) : "");
      }
    } else if (nextKind === "pause") {
      if (!overrideReplacesClassId) {
        const base =
          student.baseClassIds[0] !== undefined
            ? String(student.baseClassIds[0])
            : student.allClasses[0]
              ? String(student.allClasses[0].id)
              : "";
        setOverrideReplacesClassId(base);
      }
    }
  }

  function applyOverridePreset(preset: "next_month" | "1_week" | "4_weeks") {
    if (preset === "next_month") {
      const range = getNextMonthRange(todayIso);
      setOverrideStartDate(range.startDate);
      setOverrideEndDate(range.endDate);
      return;
    }
    const start = overrideStartDate || todayIso;
    const days = preset === "1_week" ? 6 : 27;
    setOverrideStartDate(start);
    setOverrideEndDate(addDaysToIsoDate(start, days));
  }

  async function saveEnrollmentOverride(e: React.FormEvent) {
    e.preventDefault();
    setOverrideError(null);
    if (!overrideStartDate || !overrideEndDate) {
      setOverrideError("Select both a start date and an end date.");
      return;
    }
    if (overrideStartDate > overrideEndDate) {
      setOverrideError("End date must be on or after start date.");
      return;
    }

    let payload: Record<string, unknown>;
    if (overrideKind === "switch") {
      if (!overrideReplacesClassId || !overrideClassId) {
        setOverrideError("Select both the original class and the target class.");
        return;
      }
      if (overrideReplacesClassId === overrideClassId) {
        setOverrideError(
          "Target class must be different from the class being replaced."
        );
        return;
      }
      payload = {
        kind: "switch",
        ...(editingOverrideId === null ? { studentId: student.id } : {}),
        replacesClassId: Number(overrideReplacesClassId),
        classId: Number(overrideClassId),
        startDate: overrideStartDate,
        endDate: overrideEndDate,
        note: overrideNote.trim() || null,
      };
    } else if (overrideKind === "add") {
      if (!overrideClassId) {
        setOverrideError("Select a class to add temporarily.");
        return;
      }
      payload = {
        kind: "add",
        ...(editingOverrideId === null ? { studentId: student.id } : {}),
        classId: Number(overrideClassId),
        replacesClassId: null,
        startDate: overrideStartDate,
        endDate: overrideEndDate,
        note: overrideNote.trim() || null,
      };
    } else {
      if (!overrideReplacesClassId) {
        setOverrideError("Select a class to pause temporarily.");
        return;
      }
      payload = {
        kind: "pause",
        ...(editingOverrideId === null ? { studentId: student.id } : {}),
        replacesClassId: Number(overrideReplacesClassId),
        classId: null,
        startDate: overrideStartDate,
        endDate: overrideEndDate,
        note: overrideNote.trim() || null,
      };
    }

    setSavingOverride(true);
    try {
      const url =
        editingOverrideId !== null
          ? `/api/enrollment-overrides/${editingOverrideId}`
          : "/api/enrollment-overrides";
      const res = await fetch(url, {
        method: editingOverrideId !== null ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setOverrideError(
          data.error ?? "Failed to save scheduled class change."
        );
        return;
      }
      setOverrideModalOpen(false);
      setEditingOverrideId(null);
      router.refresh();
    } catch {
      setOverrideError("Network error while saving scheduled class change.");
    } finally {
      setSavingOverride(false);
    }
  }

  async function deleteEnrollmentOverride(ov: EnrollmentOverrideDto) {
    if (
      !window.confirm(
        `Remove this scheduled class change (${formatOverrideDateRange(
          ov.startDate,
          ov.endDate
        )})?`
      )
    ) {
      return;
    }
    setDeletingOverrideId(ov.id);
    setError(null);
    try {
      const res = await fetch(`/api/enrollment-overrides/${ov.id}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to delete scheduled class change.");
        return;
      }
      router.refresh();
    } catch {
      setError("Network error while deleting scheduled class change.");
    } finally {
      setDeletingOverrideId(null);
    }
  }

  function openAddClassModal() {
    setAddClassError(null);
    setAddClassId(
      availableClassesToAdd[0] ? String(availableClassesToAdd[0].id) : ""
    );
    setAddClassModalOpen(true);
  }

  async function handleAddRegularClass(e: React.FormEvent) {
    e.preventDefault();
    setAddClassError(null);
    if (!addClassId) {
      setAddClassError("Select a class to enroll in permanently.");
      return;
    }
    const nextClassIds = Array.from(
      new Set([...student.baseClassIds, Number(addClassId)])
    );
    setAddingClass(true);
    try {
      const res = await fetch(`/api/students/${student.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ classIds: nextClassIds }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAddClassError(data.error ?? "Failed to add class.");
        return;
      }
      setAddClassModalOpen(false);
      router.refresh();
    } catch {
      setAddClassError("Network error while adding class.");
    } finally {
      setAddingClass(false);
    }
  }

  async function handleRemoveRegularClass(cls: { id: number; name: string }) {
    if (
      !window.confirm(`Remove ${student.name} from ${cls.name} permanently?`)
    ) {
      return;
    }
    setRemovingClassId(cls.id);
    setError(null);
    try {
      const nextClassIds = student.baseClassIds.filter((id) => id !== cls.id);
      const res = await fetch(`/api/students/${student.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ classIds: nextClassIds }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to remove class.");
        return;
      }
      router.refresh();
    } catch {
      setError("Network error while removing class.");
    } finally {
      setRemovingClassId(null);
    }
  }

  function toggleClass(classId: number) {
    setProfileForm((prev) => ({
      ...prev,
      classIds: prev.classIds.includes(classId)
        ? prev.classIds.filter((id) => id !== classId)
        : [...prev.classIds, classId],
    }));
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const trimmedStartingRating = profileForm.startingRating.trim();
    const payload: Record<string, unknown> = {
      name: profileForm.name.trim(),
      gender: profileForm.gender || null,
      isActive: profileForm.isActive,
      uscfId: profileForm.uscfId.trim() || null,
      startDate: profileForm.startDate || null,
      startingRating:
        trimmedStartingRating !== "" ? Number(trimmedStartingRating) : null,
      birthday: profileForm.birthday || null,
      grade: profileForm.grade.trim() || null,
      city: resolveCanonicalCity(profileForm.city, student.existingCities),
      classIds: profileForm.isActive ? profileForm.classIds : [],
    };
    if (profileForm.isActive) {
      payload.chessComId = profileForm.chessComId.trim() || null;
    }
    try {
      const res = await fetch(`/api/students/${student.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to update student.");
        return;
      }
      setEditingProfile(false);
      router.refresh();
    } catch {
      setError("Network error while updating student.");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleActive() {
    const nextIsActive = !student.isActive;
    const overrideCount = student.enrollmentOverrides.length;
    if (!nextIsActive && (student.classes.length > 0 || student.baseClasses.length > 0 || overrideCount > 0)) {
      const parts: string[] = [];
      const classCount = Math.max(student.classes.length, student.baseClasses.length);
      if (classCount > 0) {
        parts.push(
          `unenrolled from ${classCount} class${classCount === 1 ? "" : "es"}`
        );
      }
      if (overrideCount > 0) {
        parts.push(
          `${overrideCount} scheduled class change${overrideCount === 1 ? "" : "s"} will be cleared`
        );
      }
      const confirmed = window.confirm(
        `Mark ${student.name} as inactive? They will be ${parts.join(
          " and "
        )}, and only their current USCF rating and USCF standings will be tracked.`
      );
      if (!confirmed) return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/students/${student.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: nextIsActive }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to update student status.");
        return;
      }
      router.refresh();
    } catch {
      setError("Network error while updating student status.");
    } finally {
      setBusy(false);
    }
  }

  async function syncStudentRatings() {
    if (student.isActive ? !student.uscfId && !student.chessComId : !student.uscfId) {
      return;
    }
    setSyncingRatings(true);
    setSyncMessage(null);
    setError(null);
    try {
      const res = await fetch("/api/ratings/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentId: student.id }),
      });
      const data = (await res.json().catch(() => ({}))) as Partial<RatingSyncResultDto> & {
        error?: string;
      };
      if (!res.ok) {
        setSyncMessage({
          tone: "err",
          text: data.error ?? "Failed to sync ratings.",
        });
        return;
      }
      const result = data.results?.[0];
      if (!result) {
        setSyncMessage({
          tone: "err",
          text: student.isActive
            ? "No USCF ID or chess.com ID found for this student."
            : "No USCF ID found for this student.",
        });
        return;
      }
      if (result.status === "error") {
        setSyncMessage({
          tone: "err",
          text: result.error ?? "Rating lookup failed.",
        });
        return;
      }
      const parts: string[] = [];
      if (result.currentRating !== null) {
        parts.push(
          student.isActive
            ? `Live ${result.currentRating}`
            : `USCF Current ${result.currentRating}`
        );
      }
      if (student.isActive && result.officialRating !== null) {
        const month = formatSupplementMonth(result.officialSupplementDate);
        parts.push(
          `Official ${result.officialRating}${month ? ` (${month})` : ""}`
        );
      }
      if (student.isActive && result.upcomingOfficialRating !== null) {
        const month = formatSupplementMonth(result.upcomingSupplementDate);
        parts.push(
          `Upcoming ${result.upcomingOfficialRating}${month ? ` (${month})` : ""}`
        );
      }
      if (student.isActive && result.chessComRapidRating !== null) {
        parts.push(`chess.com Rapid ${result.chessComRapidRating}`);
      }
      const standingsInserted = result.standingsInserted ?? 0;
      const standingsUpdated = result.standingsUpdated ?? 0;
      if (standingsInserted > 0 || standingsUpdated > 0) {
        parts.push(
          `Standings: ${standingsInserted} new, ${standingsUpdated} updated`
        );
      }
      const changeNote =
        result.inserted === 0 && result.updated === 0
          ? "already up to date"
          : `${result.inserted} new, ${result.updated} updated`;
      if (result.status === "partial") {
        setSyncMessage({
          tone: "err",
          text: `Partially synced (${changeNote})${parts.length ? `: ${parts.join(" · ")}` : ""}. Error: ${result.error ?? "One provider failed."}`,
        });
        router.refresh();
        return;
      }
      setSyncMessage({
        tone: "ok",
        text: `${student.isActive ? "Ratings" : "USCF"} synced (${changeNote})${parts.length ? `: ${parts.join(" · ")}` : ""}.`,
      });
      router.refresh();
    } catch {
      setSyncMessage({
        tone: "err",
        text: "Network error while syncing ratings.",
      });
    } finally {
      setSyncingRatings(false);
    }
  }

  async function addRating(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const effectiveSource: RatingSource = student.isActive
      ? ratingSource
      : "USCF";
    const isUscf =
      effectiveSource === "USCF" || effectiveSource === "USCF Official";
    const parsedGames =
      isUscf && ratingIsProvisional && ratingProvisionalGames.trim() !== ""
        ? Number(ratingProvisionalGames)
        : null;
    try {
      const res = await fetch("/api/ratings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          studentId: student.id,
          source: effectiveSource,
          rating: Number(ratingValue),
          supplementDate:
            effectiveSource === "USCF Official" && ratingSupplementDate
              ? ratingSupplementDate
              : null,
          isProvisional: isUscf ? ratingIsProvisional : null,
          provisionalGames: parsedGames,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to add rating.");
        return;
      }
      setRatingValue("");
      setRatingSupplementDate("");
      setRatingIsProvisional(false);
      setRatingProvisionalGames("");
      if (
        student.isActive &&
        ratingFilter !== "all" &&
        ratingFilter !== effectiveSource
      ) {
        setRatingFilter(effectiveSource);
      }
      router.refresh();
    } catch {
      setError("Network error while adding rating.");
    } finally {
      setBusy(false);
    }
  }

  async function addStanding(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/standings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          studentId: student.id,
          type: standingType.trim(),
          ranking: Number(standingRanking),
          datetime: localDateTimeInputToIso(standingDateTime),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to add standing.");
        return;
      }
      setStandingRanking("");
      router.refresh();
    } catch {
      setError("Network error while adding standing.");
    } finally {
      setBusy(false);
    }
  }

  function openCreateHouseholdMode() {
    setHouseholdError(null);
    setParentNameInputs([""]);
    setHouseholdMode("create");
  }

  function openLinkHouseholdMode() {
    setHouseholdError(null);
    const firstOption = student.allHouseholds.find(
      (h) => h.id !== student.householdId
    );
    setLinkHouseholdId(firstOption ? String(firstOption.id) : "");
    setHouseholdMode("link");
  }

  function openEditHouseholdParentsMode() {
    setHouseholdError(null);
    setParentNameInputs(
      student.household && student.household.parentNames.length > 0
        ? [...student.household.parentNames]
        : [""]
    );
    setHouseholdMode("edit_parents");
  }

  async function handleCreateHousehold(e: React.FormEvent) {
    e.preventDefault();
    setHouseholdError(null);
    const cleaned = parentNameInputs.map((n) => n.trim()).filter(Boolean);
    setHouseholdBusy(true);
    try {
      const res = await fetch("/api/households", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          parentNames: cleaned,
          studentId: student.id,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setHouseholdError(data.error ?? "Failed to create household.");
        return;
      }
      setHouseholdMode("view");
      setPaymentPayerName(cleaned.length === 1 ? cleaned[0] : "");
      setPaymentSource(cleaned.length === 0 ? "cash" : "zelle");
      router.refresh();
    } catch {
      setHouseholdError("Network error while creating household.");
    } finally {
      setHouseholdBusy(false);
    }
  }

  async function handleSaveHouseholdParents(e: React.FormEvent) {
    e.preventDefault();
    if (!student.household) return;
    setHouseholdError(null);
    const cleaned = parentNameInputs.map((n) => n.trim()).filter(Boolean);
    setHouseholdBusy(true);
    try {
      const res = await fetch(`/api/households/${student.household.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parentNames: cleaned }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setHouseholdError(data.error ?? "Failed to update parent names.");
        return;
      }
      setHouseholdMode("view");
      if (cleaned.length === 1) setPaymentPayerName(cleaned[0]);
      else if (cleaned.length === 0) setPaymentPayerName("");
      setPaymentSource(cleaned.length === 0 ? "cash" : "zelle");
      router.refresh();
    } catch {
      setHouseholdError("Network error while updating parent names.");
    } finally {
      setHouseholdBusy(false);
    }
  }

  async function handleLinkHousehold(e: React.FormEvent) {
    e.preventDefault();
    setHouseholdError(null);
    const hhId = Number(linkHouseholdId);
    if (!Number.isInteger(hhId) || hhId <= 0) {
      setHouseholdError("Select a household to link.");
      return;
    }
    setHouseholdBusy(true);
    try {
      const res = await fetch(`/api/students/${student.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ householdId: hhId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setHouseholdError(data.error ?? "Failed to link household.");
        return;
      }
      const linked = student.allHouseholds.find((h) => h.id === hhId);
      setPaymentPayerName(
        linked && linked.parentNames.length === 1 ? linked.parentNames[0] : ""
      );
      setHouseholdMode("view");
      router.refresh();
    } catch {
      setHouseholdError("Network error while linking household.");
    } finally {
      setHouseholdBusy(false);
    }
  }

  async function handleUnlinkHousehold() {
    if (!student.household) return;
    const confirmed = window.confirm(
      `Unlink ${student.name} from household "${student.household.label}"? Existing household payments will remain on that household.`
    );
    if (!confirmed) return;
    setHouseholdBusy(true);
    setHouseholdError(null);
    try {
      const res = await fetch(`/api/students/${student.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ householdId: null }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setHouseholdError(data.error ?? "Failed to unlink household.");
        return;
      }
      setHouseholdMode("view");
      setPaymentPayerName("");
      router.refresh();
    } catch {
      setHouseholdError("Network error while unlinking household.");
    } finally {
      setHouseholdBusy(false);
    }
  }

  async function addPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!student.household) {
      setError("Assign a household before recording payments.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          householdId: student.household.id,
          payerName: paymentPayerName.trim() || null,
          amount: Number(paymentAmount),
          source: paymentSource,
          datetime: localDateTimeInputToIso(paymentDateTime),
          note: paymentNote.trim() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to record payment.");
        return;
      }
      setPaymentAmount("");
      setPaymentNote("");
      router.refresh();
    } catch {
      setError("Network error while recording payment.");
    } finally {
      setBusy(false);
    }
  }

  async function deletePayment(id: number) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/payments/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? "Failed to delete payment.");
        return;
      }
      router.refresh();
    } catch {
      setError("Network error while deleting payment.");
    } finally {
      setBusy(false);
    }
  }

  const baseVisibleRatings = useMemo(
    () =>
      student.isActive
        ? student.ratings
        : student.ratings.filter((r) => r.source === "USCF"),
    [student.isActive, student.ratings]
  );
  const canFilterRatings = student.isActive && baseVisibleRatings.length > 0;
  const effectiveRatingFilter: RatingFilter = student.isActive
    ? ratingFilter
    : "all";
  const filteredRatings = useMemo(() => {
    if (effectiveRatingFilter === "all") return baseVisibleRatings;
    const filtered = baseVisibleRatings.filter(
      (r) => r.source === effectiveRatingFilter
    );
    if (effectiveRatingFilter === "USCF Official") {
      return [...filtered].sort((a, b) => {
        const suppCmp = (b.supplementDate ?? "").localeCompare(
          a.supplementDate ?? ""
        );
        if (suppCmp !== 0) return suppCmp;
        const timeCmp = Date.parse(b.recordedAt) - Date.parse(a.recordedAt);
        if (timeCmp !== 0) return timeCmp;
        return b.id - a.id;
      });
    }
    return filtered;
  }, [baseVisibleRatings, effectiveRatingFilter]);
  const selectedRatingFilterLabel =
    effectiveRatingFilter === "all"
      ? "All"
      : formatRatingSourceOptionLabel(effectiveRatingFilter);

  function toggleRatingFilter(source: RatingSource) {
    const next: RatingFilter = ratingFilter === source ? "all" : source;
    setRatingFilter(next);
    if (next !== "all" && ratingValue === "") {
      setRatingSource(next);
    }
  }
  const effectiveRatingSource: RatingSource = student.isActive
    ? ratingSource
    : "USCF";
  const hasHistoryData =
    student.sessions.length > 0 ||
    student.payments.length > 0 ||
    student.currentBalance !== 0;

  return (
    <div>
      <div className="breadcrumb">
        <Link href="/">← Students</Link>
        <span>/</span>
        <span>{student.name}</span>
      </div>

      {error && (
        <div className="banner banner-err" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setError(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      <section className="card card-padded">
        {editingProfile ? (
          <form onSubmit={saveProfile}>
            <div className="form-grid-2">
              <div className="form-field">
                <label htmlFor="p-name" className="form-label">
                  Name *
                </label>
                <input
                  id="p-name"
                  className="input"
                  required
                  value={profileForm.name}
                  onChange={(e) =>
                    setProfileForm((p) => ({ ...p, name: e.target.value }))
                  }
                />
              </div>
              <div className="form-field">
                <label htmlFor="p-gender" className="form-label">
                  Gender
                </label>
                <select
                  id="p-gender"
                  className="select"
                  value={profileForm.gender}
                  onChange={(e) =>
                    setProfileForm((p) => ({
                      ...p,
                      gender: e.target.value as StudentGender | "",
                    }))
                  }
                >
                  <option value="">Unspecified</option>
                  <option value="female">Female</option>
                  <option value="male">Male</option>
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="p-status" className="form-label">
                  Status
                </label>
                <select
                  id="p-status"
                  className="select"
                  value={profileForm.isActive ? "active" : "inactive"}
                  onChange={(e) =>
                    setProfileForm((p) => ({
                      ...p,
                      isActive: e.target.value === "active",
                    }))
                  }
                >
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="p-uscf" className="form-label">
                  USCF ID
                </label>
                <input
                  id="p-uscf"
                  className="input mono"
                  value={profileForm.uscfId}
                  onChange={(e) =>
                    setProfileForm((p) => ({ ...p, uscfId: e.target.value }))
                  }
                />
              </div>
              {profileForm.isActive ? (
                <div className="form-field">
                  <label htmlFor="p-chess" className="form-label">
                    chess.com ID
                  </label>
                  <input
                    id="p-chess"
                    className="input mono"
                    value={profileForm.chessComId}
                    onChange={(e) =>
                      setProfileForm((p) => ({
                        ...p,
                        chessComId: e.target.value,
                      }))
                    }
                  />
                </div>
              ) : (
                <div className="form-field form-field-full">
                  <p className="form-hint">
                    Inactive students are unenrolled from classes and only track
                    current USCF rating and USCF standings.
                  </p>
                </div>
              )}
              <div className="form-field">
                <label htmlFor="p-start" className="form-label">
                  Start Date
                </label>
                <input
                  id="p-start"
                  type="date"
                  className="input tabular"
                  value={profileForm.startDate}
                  onChange={(e) =>
                    setProfileForm((p) => ({ ...p, startDate: e.target.value }))
                  }
                />
              </div>
              <div className="form-field">
                <label htmlFor="p-starting-rating" className="form-label">
                  Starting USCF Rating
                </label>
                <input
                  id="p-starting-rating"
                  type="number"
                  min={100}
                  max={3500}
                  step={1}
                  className="input tabular"
                  value={profileForm.startingRating}
                  onChange={(e) =>
                    setProfileForm((p) => ({
                      ...p,
                      startingRating: e.target.value,
                    }))
                  }
                  placeholder="e.g. 850"
                />
              </div>
              <div className="form-field">
                <label htmlFor="p-bday" className="form-label">
                  Birthday
                </label>
                <input
                  id="p-bday"
                  type="date"
                  className="input tabular"
                  value={profileForm.birthday}
                  onChange={(e) =>
                    setProfileForm((p) => ({ ...p, birthday: e.target.value }))
                  }
                />
              </div>
              <div className="form-field">
                <label htmlFor="p-grade" className="form-label">
                  Grade
                </label>
                <input
                  id="p-grade"
                  type="text"
                  className="input"
                  list="profile-grade-suggestions"
                  value={profileForm.grade}
                  onChange={(e) =>
                    setProfileForm((p) => ({ ...p, grade: e.target.value }))
                  }
                  placeholder="e.g. K, 3, 8"
                />
                <datalist id="profile-grade-suggestions">
                  {STUDENT_GRADE_SUGGESTIONS.map((g) => (
                    <option key={g} value={g} />
                  ))}
                </datalist>
              </div>
              <div className="form-field">
                <label htmlFor="p-city" className="form-label">
                  City
                </label>
                <CityField
                  id="p-city"
                  value={profileForm.city}
                  onChange={(city) =>
                    setProfileForm((p) => ({ ...p, city }))
                  }
                  existingCities={student.existingCities}
                  placeholder="e.g. Cupertino"
                />
              </div>
              {profileForm.isActive && (
                <div className="form-field form-field-full">
                  <span className="form-label">Regular / Ongoing Classes</span>
                  {student.allClasses.length === 0 ? (
                    <p className="form-hint">No classes created yet.</p>
                  ) : (
                    <div className="checkbox-grid">
                      {student.allClasses.map((cls) => {
                        const checked = profileForm.classIds.includes(cls.id);
                        return (
                          <label
                            key={cls.id}
                            className={`checkbox-pill${
                              checked ? " checkbox-pill-active" : ""
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleClass(cls.id)}
                            />
                            <span>
                              {cls.name} ({cls.location})
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className="form-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setEditingProfile(false)}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                Save Profile
              </button>
            </div>
          </form>
        ) : (
          <div>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 12,
                flexWrap: "wrap",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  flexWrap: "wrap",
                }}
              >
                <h1 className="page-title">{student.name}</h1>
                {!student.isActive && (
                  <span className="badge badge-neutral">Inactive</span>
                )}
              </div>
              <div
                style={{
                  display: "flex",
                  gap: 8,
                  flexWrap: "wrap",
                  flexShrink: 0,
                }}
              >
                <button
                  type="button"
                  className={
                    student.isActive ? "btn btn-secondary" : "btn btn-primary"
                  }
                  disabled={busy}
                  onClick={handleToggleActive}
                >
                  {student.isActive ? "Mark Inactive" : "Mark Active"}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={openEditProfile}
                >
                  Edit Profile
                </button>
              </div>
            </div>
            <div className="profile-meta tabular">
                  <span>
                    Gender:{" "}
                    {student.gender ? (
                      <span
                        className={`badge badge-compact gender-pill-${student.gender}`}
                      >
                        {formatGenderLabel(student.gender)}
                      </span>
                    ) : (
                      <strong>—</strong>
                    )}
                  </span>
                  <span>
                    USCF ID:{" "}
                    <strong className="mono">{student.uscfId ?? "—"}</strong>
                  </span>
                  {student.isActive && (
                    <span>
                      chess.com:{" "}
                      <strong className="mono">
                        {student.chessComId ?? "—"}
                      </strong>
                    </span>
                  )}
                  <span>
                    Birthday:{" "}
                    <strong>
                      {student.birthday
                        ? `${formatDateOnly(student.birthday)}${
                            age !== null ? ` (Age ${age})` : ""
                          }`
                        : "—"}
                    </strong>
                  </span>
                  <span>
                    Start Date:{" "}
                    <strong>{formatDateOnly(student.startDate)}</strong>
                  </span>
                  <span
                    title={
                      student.startingRating !== null && latestUscfCurrent
                        ? `Total gain: ${
                            latestUscfCurrent.rating - student.startingRating > 0
                              ? `+${latestUscfCurrent.rating - student.startingRating}`
                              : latestUscfCurrent.rating -
                                    student.startingRating <
                                  0
                                ? `−${Math.abs(
                                    latestUscfCurrent.rating -
                                      student.startingRating
                                  )}`
                                : "0"
                          }`
                        : undefined
                    }
                  >
                    Starting Rating:{" "}
                    <strong>{student.startingRating ?? "—"}</strong>
                  </span>
                  <span>
                    Grade: <strong>{student.grade ?? "—"}</strong>
                  </span>
                  <span>
                    City: <strong>{student.city ?? "—"}</strong>
                  </span>
                </div>
                {student.isActive ? (() => {
                  const sortedBaseClasses = [...student.baseClasses].sort(
                    (a, b) => a.name.localeCompare(b.name)
                  );
                  const activeTempClasses = student.classes
                    .filter((c) => student.tempClassIds.includes(c.id))
                    .sort((a, b) => a.name.localeCompare(b.name));
                  const upcomingCount = student.enrollmentOverrides.filter(
                    (ov) => getEnrollmentOverrideStatus(ov, todayIso) === "upcoming"
                  ).length;
                  const hasAnyClass =
                    sortedBaseClasses.length > 0 ||
                    activeTempClasses.length > 0;
                  return (
                    <div className="chips" style={{ marginTop: 12 }}>
                      {hasAnyClass ? (
                        <>
                          {sortedBaseClasses.map((cls) => {
                            const activeReplacement =
                              student.enrollmentOverrides.find(
                                (ov) =>
                                  ov.replacesClassId === cls.id &&
                                  isDateInRange(
                                    todayIso,
                                    ov.startDate,
                                    ov.endDate
                                  )
                              );
                            if (activeReplacement) {
                              const suffix =
                                activeReplacement.kind === "switch"
                                  ? `switched → ${
                                      activeReplacement.className ?? "class"
                                    }`
                                  : "paused";
                              return (
                                <span
                                  key={`base-${cls.id}`}
                                  className="badge badge-neutral class-chip-overridden"
                                  title={`Regular class (${cls.location}) — ${suffix} through ${formatDateOnly(
                                    activeReplacement.endDate
                                  )}`}
                                >
                                  {cls.name} · {suffix} thru{" "}
                                  {formatDateOnly(activeReplacement.endDate)}
                                </span>
                              );
                            }
                            return (
                              <span
                                key={`base-${cls.id}`}
                                className="badge badge-green"
                              >
                                {cls.name} · {cls.type} ({cls.location})
                              </span>
                            );
                          })}
                          {activeTempClasses.map((cls) => {
                            const activeTempOv =
                              student.enrollmentOverrides.find(
                                (ov) =>
                                  ov.classId === cls.id &&
                                  isDateInRange(
                                    todayIso,
                                    ov.startDate,
                                    ov.endDate
                                  )
                              );
                            return (
                              <span
                                key={`temp-${cls.id}`}
                                className="badge badge-brass"
                                title={
                                  activeTempOv
                                    ? `Temporary enrollment through ${formatDateOnly(
                                        activeTempOv.endDate
                                      )}`
                                    : "Temporary enrollment today"
                                }
                              >
                                Temp: {cls.name}
                                {activeTempOv
                                  ? ` · thru ${formatDateOnly(
                                      activeTempOv.endDate
                                    )}`
                                  : ""}
                              </span>
                            );
                          })}
                        </>
                      ) : (
                        <span className="badge badge-neutral">
                          No classes assigned
                        </span>
                      )}
                      {upcomingCount > 0 && (
                        <a
                          href="#scheduled-changes"
                          className="badge badge-info override-chip-link"
                        >
                          {upcomingCount} upcoming{" "}
                          {upcomingCount === 1 ? "exception" : "exceptions"}
                        </a>
                      )}
                    </div>
                  );
                })() : (
                  <p className="form-hint" style={{ marginTop: 10 }}>
                    Inactive student — tracking current USCF rating and USCF
                    standings only.
                  </p>
                )}
          </div>
        )}
      </section>

      {/* Household & Parents Card */}
      <section className="card card-padded" style={{ marginTop: 16 }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div>
            <h2 className="card-title" style={{ marginBottom: 4 }}>
              Household &amp; Parents
            </h2>
            {student.household ? (
              <div>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    flexWrap: "wrap",
                    marginBottom: 6,
                  }}
                >
                  <strong style={{ fontSize: "0.98rem" }}>
                    {student.household.label}
                  </strong>
                  <span className="badge badge-neutral badge-compact">
                    {student.household.parentNames.length === 0
                      ? "Cash / no parent"
                      : `${student.household.parentNames.length} parent${student.household.parentNames.length === 1 ? "" : "s"}`}
                  </span>
                </div>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    flexWrap: "wrap",
                    fontSize: "0.84rem",
                    color: "var(--ink-secondary)",
                  }}
                >
                  <span>Students:</span>
                  {student.household.students.map((st) =>
                    st.id === student.id ? (
                      <span
                        key={st.id}
                        className="badge badge-green badge-compact"
                      >
                        {st.name} (this student)
                      </span>
                    ) : (
                      <Link
                        key={st.id}
                        href={`/students/${st.id}`}
                        className={`badge badge-compact ${
                          st.isActive ? "badge-info" : "badge-neutral"
                        }`}
                        style={{ textDecoration: "none" }}
                      >
                        {st.name}
                      </Link>
                    )
                  )}
                </div>
              </div>
            ) : (
              <p className="card-subtitle" style={{ margin: 0 }}>
                No household assigned yet. Add parent name(s) or link to an
                existing household so payments can be tracked.
              </p>
            )}
          </div>

          {householdMode === "view" && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {student.household ? (
                <>
                  <Link
                    href={`/payments?household=${student.household.id}`}
                    className="btn btn-secondary btn-sm"
                  >
                    Payments →
                  </Link>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={householdBusy}
                    onClick={openEditHouseholdParentsMode}
                  >
                    Edit Parents
                  </button>
                  {student.allHouseholds.length > 1 && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={householdBusy}
                      onClick={openLinkHouseholdMode}
                    >
                      Switch
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={householdBusy}
                    onClick={handleUnlinkHousehold}
                  >
                    Unlink
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={householdBusy}
                    onClick={openCreateHouseholdMode}
                  >
                    + Create Household
                  </button>
                  {student.allHouseholds.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={householdBusy}
                      onClick={openLinkHouseholdMode}
                    >
                      Link Existing
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {householdError && (
          <div
            className="banner banner-err"
            role="alert"
            style={{ marginTop: 12, marginBottom: 0 }}
          >
            <span>{householdError}</span>
          </div>
        )}

        {(householdMode === "create" || householdMode === "edit_parents") && (
          <form
            onSubmit={
              householdMode === "create"
                ? handleCreateHousehold
                : handleSaveHouseholdParents
            }
            style={{ marginTop: 14 }}
          >
            <div style={{ display: "grid", gap: 8, maxWidth: 480 }}>
              {parentNameInputs.map((val, idx) => (
                <div
                  key={idx}
                  style={{ display: "flex", gap: 8, alignItems: "center" }}
                >
                  <input
                    type="text"
                    className="input"
                    placeholder={`Parent ${idx + 1} full name (optional — leave blank for cash-only)`}
                    aria-label={`Parent ${idx + 1} name`}
                    maxLength={120}
                    value={val}
                    onChange={(e) =>
                      setParentNameInputs((prev) =>
                        prev.map((v, i) => (i === idx ? e.target.value : v))
                      )
                    }
                  />
                  {parentNameInputs.length > 1 && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      aria-label={`Remove parent ${idx + 1}`}
                      onClick={() =>
                        setParentNameInputs((prev) =>
                          prev.filter((_, i) => i !== idx)
                        )
                      }
                    >
                      ✕
                    </button>
                  )}
                </div>
              ))}
            </div>
            <div
              style={{
                display: "flex",
                gap: 8,
                alignItems: "center",
                marginTop: 12,
                flexWrap: "wrap",
              }}
            >
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={parentNameInputs.length >= 10}
                onClick={() => setParentNameInputs((prev) => [...prev, ""])}
              >
                + Add another parent
              </button>
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={householdBusy}
              >
                {householdBusy
                  ? "Saving…"
                  : householdMode === "create"
                    ? "Save Household"
                    : "Save Parents"}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setHouseholdError(null);
                  setHouseholdMode("view");
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {householdMode === "link" && (
          <form
            onSubmit={handleLinkHousehold}
            style={{
              display: "flex",
              gap: 8,
              alignItems: "center",
              marginTop: 14,
              flexWrap: "wrap",
            }}
          >
            <select
              aria-label="Select existing household"
              className="select"
              style={{ minWidth: 260, maxWidth: 480 }}
              required
              value={linkHouseholdId}
              onChange={(e) => setLinkHouseholdId(e.target.value)}
            >
              <option value="">Select household…</option>
              {student.allHouseholds
                .filter((h) => h.id !== student.householdId)
                .map((h) => (
                  <option key={h.id} value={String(h.id)}>
                    {h.label}
                    {h.parentNames.length > 0 && h.students.length > 0
                      ? ` (${h.students.map((s) => s.name).join(", ")})`
                      : ""}
                  </option>
                ))}
            </select>
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={householdBusy || !linkHouseholdId}
            >
              {householdBusy ? "Linking…" : "Link Household"}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setHouseholdError(null);
                setHouseholdMode("view");
              }}
            >
              Cancel
            </button>
          </form>
        )}
      </section>

      {student.isActive && (() => {
        const activeAndUpcoming = student.enrollmentOverrides.filter(
          (ov) => getEnrollmentOverrideStatus(ov, todayIso) !== "past"
        );
        const pastOverrides = student.enrollmentOverrides.filter(
          (ov) => getEnrollmentOverrideStatus(ov, todayIso) === "past"
        );

        const renderOverrideRow = (ov: EnrollmentOverrideDto) => {
          const status = getEnrollmentOverrideStatus(ov, todayIso);
          const statusBadge =
            status === "active"
              ? { cls: "badge-green", label: "Active now" }
              : status === "upcoming"
                ? { cls: "badge-info", label: "Upcoming" }
                : { cls: "badge-neutral", label: "Past" };
          const summary =
            ov.kind === "switch"
              ? `Temp switch: ${ov.replacesClassName ?? "Unknown class"} → ${
                  ov.className ?? "Unknown class"
                }`
              : ov.kind === "add"
                ? `Temp add: + ${ov.className ?? "Unknown class"}`
                : `Temp pause: ${ov.replacesClassName ?? "Unknown class"}`;
          const resumeDate = addDaysToIsoDate(ov.endDate, 1);
          const detailLine =
            ov.kind === "switch"
              ? `Returns to ${ov.replacesClassName ?? "original class"} on ${formatDateOnly(
                  resumeDate
                )}`
              : ov.kind === "add"
                ? `Extra class ends after ${formatDateOnly(ov.endDate)}`
                : `Resumes ${ov.replacesClassName ?? "class"} on ${formatDateOnly(
                    resumeDate
                  )}`;

          return (
            <div key={ov.id} className="enrollment-override-row">
              <div className="enrollment-override-main">
                <div className="enrollment-override-title">
                  <span className={`badge badge-compact ${statusBadge.cls}`}>
                    {statusBadge.label}
                  </span>
                  <strong>{summary}</strong>
                </div>
                <div className="sub-text tabular">
                  {formatOverrideDateRange(ov.startDate, ov.endDate)} ·{" "}
                  {detailLine}
                </div>
                {ov.note && <div className="sub-text">Note: {ov.note}</div>}
              </div>
              <div className="enrollment-override-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={deletingOverrideId === ov.id}
                  onClick={() => openEditOverrideModal(ov)}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={deletingOverrideId === ov.id}
                  onClick={() => void deleteEnrollmentOverride(ov)}
                >
                  {deletingOverrideId === ov.id ? "…" : "Delete"}
                </button>
              </div>
            </div>
          );
        };

        const sortedBaseClasses = [...student.baseClasses].sort((a, b) =>
          a.name.localeCompare(b.name)
        );

        return (
          <section
            id="scheduled-changes"
            className="card"
            style={{ marginBottom: 20 }}
          >
            <div className="card-header">
              <div>
                <h2 className="card-title">Classes &amp; Scheduled Exceptions</h2>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={availableClassesToAdd.length === 0}
                  title={
                    availableClassesToAdd.length === 0
                      ? "Student is already enrolled in all classes"
                      : "Permanently enroll in a class"
                  }
                  onClick={openAddClassModal}
                >
                  + Add Class
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={student.allClasses.length === 0}
                  onClick={openCreateOverrideModal}
                >
                  + Schedule Exception
                </button>
              </div>
            </div>

            <div className="card-body">
              <div style={{ marginBottom: 18 }}>
                <div className="classes-subsection-label">
                  Regularly Scheduled Classes ({sortedBaseClasses.length})
                </div>
              {sortedBaseClasses.length === 0 ? (
                <p className="sub-text" style={{ margin: 0 }}>
                  No regularly scheduled classes assigned.
                </p>
              ) : (
                <div className="regular-class-list">
                  {sortedBaseClasses.map((cls) => {
                    const activeSwitch = activeAndUpcoming.find(
                      (ov) =>
                        ov.kind === "switch" &&
                        ov.replacesClassId === cls.id &&
                        isDateInRange(todayIso, ov.startDate, ov.endDate)
                    );
                    const scheduledPauses = activeAndUpcoming.filter(
                      (ov) =>
                        ov.kind === "pause" && ov.replacesClassId === cls.id
                    );
                    const isActivelyPaused = scheduledPauses.some((ov) =>
                      isDateInRange(todayIso, ov.startDate, ov.endDate)
                    );
                    return (
                      <div key={cls.id} className="regular-class-row">
                        <div className="enrollment-override-main">
                          <div className="enrollment-override-title">
                            <strong>{cls.name}</strong>
                            <span className="badge badge-neutral badge-compact">
                              {cls.type}
                            </span>
                            <span
                              className={`badge badge-compact ${
                                cls.location === "online"
                                  ? "badge-info"
                                  : "badge-neutral"
                              }`}
                            >
                              {cls.location}
                            </span>
                          </div>
                          <div className="sub-text tabular">
                            {formatClassSchedulesSummary(cls.schedules)}
                          </div>
                          {scheduledPauses.map((ov) => (
                            <div
                              key={ov.id}
                              className="regular-class-pause-note tabular"
                            >
                              Paused{" "}
                              {formatOverrideDateRange(
                                ov.startDate,
                                ov.endDate
                              )}
                              {ov.note ? ` · ${ov.note}` : ""}
                            </div>
                          ))}
                        </div>
                        <div className="enrollment-override-actions">
                          {activeSwitch ? (
                            <span className="badge badge-brass badge-compact">
                              Switched → {activeSwitch.className ?? "class"}{" "}
                              thru {formatDateOnly(activeSwitch.endDate)}
                            </span>
                          ) : !isActivelyPaused ? (
                            <span className="badge badge-green badge-compact">
                              Regular
                            </span>
                          ) : null}
                          <button
                            type="button"
                            className="btn-icon-remove"
                            aria-label={`Remove ${cls.name}`}
                            title={`Remove ${cls.name}`}
                            disabled={removingClassId === cls.id}
                            onClick={() => void handleRemoveRegularClass(cls)}
                          >
                            ×
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div>
              <div className="classes-subsection-label">
                Overrides &amp; Exceptions ({activeAndUpcoming.length}{" "}
                active/upcoming)
              </div>
              {activeAndUpcoming.length === 0 ? (
                <div className="empty-state" style={{ padding: "14px 12px" }}>
                  <p className="empty-state-desc" style={{ marginBottom: 0 }}>
                    No active or upcoming overrides or exceptions.
                  </p>
                </div>
              ) : (
                <div className="enrollment-override-list">
                  {activeAndUpcoming.map(renderOverrideRow)}
                </div>
              )}
            </div>

            {pastOverrides.length > 0 && (
              <div style={{ marginTop: 12 }}>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setShowPastOverrides((prev) => !prev)}
                >
                  {showPastOverrides ? "Hide" : "Show"} past (
                  {pastOverrides.length})
                </button>
                {showPastOverrides && (
                  <div
                    className="enrollment-override-list"
                    style={{ marginTop: 8 }}
                  >
                    {pastOverrides.map(renderOverrideRow)}
                  </div>
                )}
              </div>
            )}
            </div>
          </section>
        );
      })()}

      <div className="detail-grid">
        {/* Ratings Card */}
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">
                {student.isActive ? "Ratings" : "USCF Rating"}
              </h2>
              <p className="card-subtitle">
                {student.isActive
                  ? "USCF live, monthly official supplements, and chess.com Rapid history"
                  : "Current USCF rating history"}
              </p>
              {(student.uscfId || (student.isActive && student.chessComId)) &&
                (() => {
                  const formatAgeAgo = (iso: string) => {
                    const age = formatCompactRelativeAge(iso, nowMs);
                    return age === null
                      ? ""
                      : age === "now"
                        ? "just now"
                        : `${age} ago`;
                  };
                  const uscfTier = student.uscfSyncError
                    ? "err"
                    : student.uscfSyncedAt
                      ? (getSyncFreshnessTier(student.uscfSyncedAt, nowMs) ??
                        "older")
                      : "older";
                  const chessComTier = student.chessComSyncError
                    ? "err"
                    : student.chessComSyncedAt
                      ? (getSyncFreshnessTier(
                          student.chessComSyncedAt,
                          nowMs
                        ) ?? "older")
                      : "older";
                  const uscfText = [
                    student.uscfSyncedAt
                      ? `USCF synced ${formatAgeAgo(student.uscfSyncedAt)}`
                      : "USCF not synced yet",
                    student.uscfSyncError
                      ? `error (${formatShortSyncError(student.uscfSyncError)})`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  const chessComText = [
                    student.chessComSyncedAt
                      ? `chess.com synced ${formatAgeAgo(student.chessComSyncedAt)}`
                      : "chess.com not synced yet",
                    student.chessComSyncError
                      ? `error (${formatShortSyncError(student.chessComSyncError)})`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ");

                  return (
                    <div className="sync-status-bar tabular">
                      {student.uscfId && (
                        <span
                          className="sync-status-note"
                          title={[
                            student.uscfSyncedAt
                              ? `USCF synced: ${formatPacificDateTime(student.uscfSyncedAt)}`
                              : "USCF has not been synced yet",
                            student.uscfSyncError
                              ? `Error: ${student.uscfSyncError}`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        >
                          <span
                            className={`sync-status-dot sync-status-dot-${uscfTier}`}
                            aria-hidden="true"
                          />
                          <span>{uscfText}</span>
                        </span>
                      )}
                      {student.isActive && student.chessComId && (
                        <span
                          className="sync-status-note"
                          title={[
                            student.chessComSyncedAt
                              ? `chess.com synced: ${formatPacificDateTime(student.chessComSyncedAt)}`
                              : "chess.com has not been synced yet",
                            student.chessComSyncError
                              ? `Error: ${student.chessComSyncError}`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        >
                          <span
                            className={`sync-status-dot sync-status-dot-${chessComTier}`}
                            aria-hidden="true"
                          />
                          <span>{chessComText}</span>
                        </span>
                      )}
                    </div>
                  );
                })()}
            </div>
            <div
              style={{
                display: "flex",
                gap: 8,
                alignItems: "center",
                flexWrap: "wrap",
              }}
            >
              <div
                className="chips tabular"
                role={canFilterRatings ? "group" : undefined}
                aria-label={
                  canFilterRatings ? "Filter ratings by type" : undefined
                }
              >
                {(() => {
                  const isActive = effectiveRatingFilter === "USCF";
                  const isDimmed = effectiveRatingFilter !== "all" && !isActive;
                  const baseTitle = [
                    student.uscfLastEventDate
                      ? `Last USCF event: ${formatDateOnly(student.uscfLastEventDate)}`
                      : null,
                    latestUscfCurrent
                      ? `Last changed: ${formatPacificDateTime(latestUscfCurrent.recordedAt)}`
                      : null,
                    student.uscfId
                      ? student.uscfSyncedAt
                        ? `Last synced: ${formatPacificDateTime(student.uscfSyncedAt)}`
                        : "Not synced yet"
                      : null,
                    student.uscfSyncError
                      ? `Sync error: ${student.uscfSyncError}`
                      : null,
                  ].filter(Boolean);
                  const content = (
                    <>
                      {student.isActive ? "USCF Live:" : "USCF Current:"}{" "}
                      {latestUscfCurrent
                        ? `${latestUscfCurrent.rating}${
                            formatProvisionalTag(
                              latestUscfCurrent.isProvisional,
                              latestUscfCurrent.provisionalGames
                            )
                              ? ` ${formatProvisionalTag(
                                  latestUscfCurrent.isProvisional,
                                  latestUscfCurrent.provisionalGames
                                )}`
                              : ""
                          }`
                        : "—"}
                      {canFilterRatings && isActive && (
                        <span className="rating-chip-clear" aria-hidden="true">
                          ×
                        </span>
                      )}
                    </>
                  );
                  if (!canFilterRatings) {
                    return (
                      <span
                        className="badge badge-green"
                        title={baseTitle.join(" · ") || undefined}
                      >
                        {content}
                      </span>
                    );
                  }
                  const hint = isActive
                    ? "Showing USCF Live only · Click to show all"
                    : "Click to filter by USCF Live";
                  return (
                    <button
                      type="button"
                      className={`badge badge-green rating-chip-btn${
                        isActive ? " rating-chip-btn-active" : ""
                      }${isDimmed ? " rating-chip-btn-dimmed" : ""}`}
                      aria-pressed={isActive}
                      title={[...baseTitle, hint].join(" · ")}
                      onClick={() => toggleRatingFilter("USCF")}
                    >
                      {content}
                    </button>
                  );
                })()}
                {student.isActive &&
                  latestUscfOfficial &&
                  (() => {
                    const isActive = effectiveRatingFilter === "USCF Official";
                    const isDimmed =
                      effectiveRatingFilter !== "all" && !isActive;
                    const baseTitle = [
                      `Last changed: ${formatPacificDateTime(latestUscfOfficial.recordedAt)}`,
                      student.uscfId
                        ? student.uscfSyncedAt
                          ? `Last synced: ${formatPacificDateTime(student.uscfSyncedAt)}`
                          : "Not synced yet"
                        : null,
                      student.uscfSyncError
                        ? `Sync error: ${student.uscfSyncError}`
                        : null,
                    ].filter(Boolean);
                    const content = (
                      <>
                        Official: {latestUscfOfficial.rating}
                        {formatSupplementMonth(latestUscfOfficial.supplementDate)
                          ? ` · ${formatSupplementMonth(
                              latestUscfOfficial.supplementDate
                            )}`
                          : ""}
                        {canFilterRatings && isActive && (
                          <span
                            className="rating-chip-clear"
                            aria-hidden="true"
                          >
                            ×
                          </span>
                        )}
                      </>
                    );
                    if (!canFilterRatings) {
                      return (
                        <span
                          className="badge badge-brass"
                          title={baseTitle.join(" · ")}
                        >
                          {content}
                        </span>
                      );
                    }
                    const hint = isActive
                      ? "Showing USCF Official only · Click to show all"
                      : "Click to filter by USCF Official";
                    return (
                      <button
                        type="button"
                        className={`badge badge-brass rating-chip-btn${
                          isActive ? " rating-chip-btn-active" : ""
                        }${isDimmed ? " rating-chip-btn-dimmed" : ""}`}
                        aria-pressed={isActive}
                        title={[...baseTitle, hint].join(" · ")}
                        onClick={() => toggleRatingFilter("USCF Official")}
                      >
                        {content}
                      </button>
                    );
                  })()}
                {student.isActive &&
                  upcomingUscfOfficial &&
                  (() => {
                    const isActive = effectiveRatingFilter === "USCF Official";
                    const isDimmed =
                      effectiveRatingFilter !== "all" && !isActive;
                    const baseTitle = [
                      `Last changed: ${formatPacificDateTime(upcomingUscfOfficial.recordedAt)}`,
                      student.uscfId
                        ? student.uscfSyncedAt
                          ? `Last synced: ${formatPacificDateTime(student.uscfSyncedAt)}`
                          : "Not synced yet"
                        : null,
                      student.uscfSyncError
                        ? `Sync error: ${student.uscfSyncError}`
                        : null,
                    ].filter(Boolean);
                    const content = (
                      <>
                        Upcoming: {upcomingUscfOfficial.rating}
                        {formatSupplementMonth(
                          upcomingUscfOfficial.supplementDate
                        )
                          ? ` · ${formatSupplementMonth(
                              upcomingUscfOfficial.supplementDate
                            )}`
                          : ""}
                        {canFilterRatings &&
                          isActive &&
                          !latestUscfOfficial && (
                            <span
                              className="rating-chip-clear"
                              aria-hidden="true"
                            >
                              ×
                            </span>
                          )}
                      </>
                    );
                    if (!canFilterRatings) {
                      return (
                        <span
                          className="badge badge-neutral"
                          title={baseTitle.join(" · ")}
                        >
                          {content}
                        </span>
                      );
                    }
                    const hint = isActive
                      ? "Showing USCF Official only · Click to show all"
                      : "Click to filter by USCF Official";
                    return (
                      <button
                        type="button"
                        className={`badge badge-neutral rating-chip-btn${
                          isActive ? " rating-chip-btn-active" : ""
                        }${isDimmed ? " rating-chip-btn-dimmed" : ""}`}
                        aria-pressed={isActive}
                        title={[...baseTitle, hint].join(" · ")}
                        onClick={() => toggleRatingFilter("USCF Official")}
                      >
                        {content}
                      </button>
                    );
                  })()}
                {student.isActive &&
                  (() => {
                    const isActive = effectiveRatingFilter === "chess.com";
                    const isDimmed =
                      effectiveRatingFilter !== "all" && !isActive;
                    const baseTitle = [
                      latestChessComSnapshot
                        ? `Last changed: ${formatPacificDateTime(latestChessComSnapshot.recordedAt)}`
                        : null,
                      student.chessComId
                        ? student.chessComSyncedAt
                          ? `Last synced: ${formatPacificDateTime(student.chessComSyncedAt)}`
                          : "Not synced yet"
                        : null,
                      student.chessComSyncError
                        ? `Sync error: ${student.chessComSyncError}`
                        : null,
                    ].filter(Boolean);
                    const content = (
                      <>
                        chess.com Rapid: {latestChessCom ?? "—"}
                        {canFilterRatings && isActive && (
                          <span
                            className="rating-chip-clear"
                            aria-hidden="true"
                          >
                            ×
                          </span>
                        )}
                      </>
                    );
                    if (!canFilterRatings) {
                      return (
                        <span
                          className="badge badge-info"
                          title={baseTitle.join(" · ") || undefined}
                        >
                          {content}
                        </span>
                      );
                    }
                    const hint = isActive
                      ? "Showing chess.com Rapid only · Click to show all"
                      : "Click to filter by chess.com Rapid";
                    return (
                      <button
                        type="button"
                        className={`badge badge-info rating-chip-btn${
                          isActive ? " rating-chip-btn-active" : ""
                        }${isDimmed ? " rating-chip-btn-dimmed" : ""}`}
                        aria-pressed={isActive}
                        title={[...baseTitle, hint].join(" · ")}
                        onClick={() => toggleRatingFilter("chess.com")}
                      >
                        {content}
                      </button>
                    );
                  })()}
              </div>
              {(student.uscfId || (student.isActive && student.chessComId)) && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={syncStudentRatings}
                  disabled={syncingRatings || busy}
                >
                  {syncingRatings
                    ? "Syncing…"
                    : student.isActive
                      ? "Sync Ratings"
                      : "Sync USCF"}
                </button>
              )}
            </div>
          </div>
          {(student.uscfSyncError ||
            (student.isActive && student.chessComSyncError)) && (
            <div
              className="banner banner-err"
              style={{ margin: "12px 16px 0", flexDirection: "column", alignItems: "flex-start", gap: 4 }}
              role="alert"
            >
              {student.uscfSyncError && (
                <span>
                  <strong>USCF sync error:</strong> {student.uscfSyncError}
                </span>
              )}
              {student.isActive && student.chessComSyncError && (
                <span>
                  <strong>chess.com sync error:</strong>{" "}
                  {student.chessComSyncError}
                </span>
              )}
            </div>
          )}
          {syncMessage && (
            <div
              className={`banner ${
                syncMessage.tone === "ok" ? "banner-ok" : "banner-err"
              }`}
              style={{ margin: "12px 16px 0" }}
              role="status"
            >
              <span>{syncMessage.text}</span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setSyncMessage(null)}
              >
                Dismiss
              </button>
            </div>
          )}
          {baseVisibleRatings.length === 0 ? (
            <div className="empty-state">
              <p className="empty-state-desc" style={{ marginBottom: 0 }}>
                {student.isActive
                  ? "No ratings recorded yet."
                  : "No current USCF ratings recorded yet."}
              </p>
            </div>
          ) : filteredRatings.length === 0 ? (
            <div className="empty-state">
              <p className="empty-state-desc">
                No {selectedRatingFilterLabel} ratings recorded yet.
              </p>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setRatingFilter("all")}
              >
                Show All Ratings ({baseVisibleRatings.length})
              </button>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Source</th>
                    <th>Rating</th>
                    <th>Recorded</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRatings.map((r) => {
                    const provTag = formatProvisionalTag(
                      r.isProvisional,
                      r.provisionalGames
                    );
                    const effMonth = formatSupplementMonth(r.supplementDate);
                    const delta = ratingDeltas.get(r.id) ?? null;
                    const recencyAge = formatCompactRelativeAge(
                      r.recordedAt,
                      nowMs
                    );
                    const recencyTier = getRatingRecencyTier(
                      r.recordedAt,
                      nowMs
                    );
                    const isUpcomingOfficial =
                      r.source === "USCF Official" &&
                      r.supplementDate !== null &&
                      r.supplementDate > todayIso;
                    return (
                      <tr key={r.id}>
                        <td>
                          <span
                            className={`badge ${
                              r.source === "USCF"
                                ? "badge-green"
                                : r.source === "USCF Official"
                                  ? isUpcomingOfficial
                                    ? "badge-neutral"
                                    : "badge-brass"
                                  : "badge-info"
                            }`}
                          >
                            {isUpcomingOfficial
                              ? "USCF Official (Upcoming)"
                              : student.isActive
                                ? formatRatingSourceOptionLabel(r.source)
                                : r.source}
                          </span>
                        </td>
                        <td className="tabular">
                          <strong>{r.rating}</strong>
                          {provTag && (
                            <span className="rating-meta-tag">{provTag}</span>
                          )}
                          {delta !== null && delta > 0 && (
                            <span className="delta delta-up tabular">
                              ▲ +{delta}
                            </span>
                          )}
                          {delta !== null && delta < 0 && (
                            <span className="delta delta-down tabular">
                              ▼ −{Math.abs(delta)}
                            </span>
                          )}
                          {delta === 0 && (
                            <span className="delta delta-flat tabular">0</span>
                          )}
                        </td>
                        <td
                          className="tabular sub-text"
                          style={{ display: "table-cell" }}
                        >
                          <div>
                            {formatPacificDateTime(r.recordedAt)}
                            {recencyAge && recencyTier && (
                              <span
                                className={`rating-age-tag rating-age-${recencyTier} tabular`}
                              >
                                {recencyAge}
                              </span>
                            )}
                          </div>
                          {effMonth && (
                            <div style={{ fontSize: "0.88em" }}>
                              Effective {effMonth}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <form className="inline-form-row" onSubmit={addRating}>
            {student.isActive && (
              <div className="form-field">
                <label htmlFor="r-source" className="form-label">
                  Source
                </label>
                <select
                  id="r-source"
                  className="select"
                  value={ratingSource}
                  onChange={(e) => setRatingSource(e.target.value as RatingSource)}
                >
                  {RATING_SOURCES.map((src) => (
                    <option key={src} value={src}>
                      {formatRatingSourceOptionLabel(src)}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="form-field">
              <label htmlFor="r-val" className="form-label">
                {student.isActive ? "Rating" : "USCF Rating"}
              </label>
              <input
                id="r-val"
                type="number"
                min={100}
                max={3500}
                required
                className="input tabular"
                placeholder="e.g. 1650"
                value={ratingValue}
                onChange={(e) => setRatingValue(e.target.value)}
              />
            </div>
            {effectiveRatingSource === "USCF Official" && (
              <div className="form-field">
                <label htmlFor="r-supp" className="form-label">
                  Supplement Date
                </label>
                <input
                  id="r-supp"
                  type="date"
                  className="input tabular"
                  value={ratingSupplementDate}
                  onChange={(e) => setRatingSupplementDate(e.target.value)}
                />
              </div>
            )}
            {(effectiveRatingSource === "USCF" ||
              effectiveRatingSource === "USCF Official") && (
              <>
                <div
                  className="form-field"
                  style={{ justifyContent: "flex-end", paddingBottom: 8 }}
                >
                  <label
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      fontSize: "0.85rem",
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={ratingIsProvisional}
                      onChange={(e) => setRatingIsProvisional(e.target.checked)}
                    />
                    Provisional
                  </label>
                </div>
                {ratingIsProvisional && (
                  <div className="form-field" style={{ maxWidth: 110 }}>
                    <label htmlFor="r-pgames" className="form-label">
                      Games (&lt;26)
                    </label>
                    <input
                      id="r-pgames"
                      type="number"
                      min={0}
                      max={25}
                      className="input tabular"
                      placeholder="e.g. 14"
                      value={ratingProvisionalGames}
                      onChange={(e) =>
                        setRatingProvisionalGames(e.target.value)
                      }
                    />
                  </div>
                )}
              </>
            )}
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Add Rating
            </button>
          </form>
        </section>

        {/* Standings Card */}
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">
                {student.isActive ? "Standings" : "USCF Standings"}
              </h2>
              <p className="card-subtitle">
                National top 100 and category rankings
              </p>
            </div>
            {student.standings[0] && (
              <span className="badge badge-brass tabular">
                Latest: #{student.standings[0].ranking}
              </span>
            )}
          </div>
          {student.standings.length === 0 ? (
            <div className="empty-state">
              <p className="empty-state-desc" style={{ marginBottom: 0 }}>
                No standings recorded yet.
              </p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Type</th>
                    <th className="text-right">Rank</th>
                    <th>Date / Time</th>
                  </tr>
                </thead>
                <tbody>
                  {student.standings.map((st) => (
                    <tr key={st.id}>
                      <td>
                        <span className="badge badge-brass">{st.type}</span>
                      </td>
                      <td className="text-right tabular">
                        <strong>#{st.ranking}</strong>
                      </td>
                      <td className="tabular sub-text" style={{ display: "table-cell" }}>
                        {formatDateTime(st.datetime)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <form className="inline-form-row" onSubmit={addStanding}>
            <div className="form-field" style={{ minWidth: 160 }}>
              <label htmlFor="st-type" className="form-label">
                Type
              </label>
              <input
                id="st-type"
                list="standing-type-options"
                className="input"
                required
                value={standingType}
                onChange={(e) => setStandingType(e.target.value)}
                placeholder="e.g. USCF top 100"
              />
              <datalist id="standing-type-options">
                {STANDING_TYPE_SUGGESTIONS.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </div>
            <div className="form-field" style={{ maxWidth: 96 }}>
              <label htmlFor="st-rank" className="form-label">
                Ranking
              </label>
              <input
                id="st-rank"
                type="number"
                min={1}
                required
                className="input tabular"
                placeholder="#"
                value={standingRanking}
                onChange={(e) => setStandingRanking(e.target.value)}
              />
            </div>
            <div className="form-field" style={{ minWidth: 180 }}>
              <label htmlFor="st-dt" className="form-label">
                Date & Time
              </label>
              <input
                id="st-dt"
                type="datetime-local"
                className="input tabular"
                required
                value={standingDateTime}
                onChange={(e) => setStandingDateTime(e.target.value)}
              />
            </div>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Add
            </button>
          </form>
        </section>

        {/* Attendance History Card (Active View) */}
        {student.isActive && (
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Attendance History</h2>
              <p className="card-subtitle tabular">
                {attendanceMode === "all" ? (
                  <>
                    {student.sessions.length} session
                    {student.sessions.length === 1 ? "" : "s"} attended
                  </>
                ) : (
                  <>
                    {visibleSessions.length} session
                    {visibleSessions.length === 1 ? "" : "s"} in{" "}
                    {formatShortYearMonthLabel(selectedAttendanceMonth)}
                    {student.sessions.length > 0
                      ? ` · ${student.sessions.length} total`
                      : ""}
                  </>
                )}
              </p>
            </div>
            {student.sessions.length > 0 && (
              <div className="month-controls">
                <div className="month-switcher" style={{ height: 32 }}>
                  <button
                    type="button"
                    className="month-switcher-btn"
                    style={{ width: 28 }}
                    aria-label="Previous month"
                    onClick={() => {
                      if (attendanceMode === "all") {
                        setSelectedAttendanceMonth(
                          shiftYearMonthKey(currentMonthKey, -1)
                        );
                        setAttendanceMode("month");
                      } else {
                        setSelectedAttendanceMonth((m) =>
                          shiftYearMonthKey(m, -1)
                        );
                      }
                    }}
                  >
                    ‹
                  </button>
                  <button
                    type="button"
                    className={`month-switcher-label tabular${
                      attendanceMode === "month"
                        ? " month-switcher-label-active"
                        : ""
                    }`}
                    aria-pressed={attendanceMode === "month"}
                    onClick={() => setAttendanceMode("month")}
                  >
                    {formatShortYearMonthLabel(selectedAttendanceMonth)}
                  </button>
                  <button
                    type="button"
                    className="month-switcher-btn"
                    style={{ width: 28 }}
                    aria-label="Next month"
                    disabled={
                      attendanceMode === "month" &&
                      selectedAttendanceMonth >= maxAttendanceMonth
                    }
                    onClick={() => {
                      if (attendanceMode === "all") {
                        setSelectedAttendanceMonth(currentMonthKey);
                        setAttendanceMode("month");
                      } else {
                        setSelectedAttendanceMonth((m) =>
                          shiftYearMonthKey(m, 1)
                        );
                      }
                    }}
                  >
                    ›
                  </button>
                </div>
                {attendanceMode === "month" &&
                  selectedAttendanceMonth !== currentMonthKey && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() =>
                        setSelectedAttendanceMonth(currentMonthKey)
                      }
                    >
                      This Month
                    </button>
                  )}
                <button
                  type="button"
                  className={`filter-pill${
                    attendanceMode === "all" ? " filter-pill-active" : ""
                  }`}
                  aria-pressed={attendanceMode === "all"}
                  onClick={() =>
                    setAttendanceMode((prev) =>
                      prev === "all" ? "month" : "all"
                    )
                  }
                >
                  <span>Full History</span>
                  <span className="filter-pill-count tabular">
                    {student.sessions.length}
                  </span>
                </button>
              </div>
            )}
          </div>
          {student.sessions.length === 0 ? (
            <div className="empty-state">
              <p className="empty-state-desc" style={{ marginBottom: 0 }}>
                No sessions logged for this student yet.
              </p>
            </div>
          ) : visibleSessions.length === 0 ? (
            <div className="empty-state">
              <p className="empty-state-desc">
                No sessions logged in{" "}
                {formatYearMonthLabel(selectedAttendanceMonth)}.
              </p>
              <div
                style={{
                  display: "flex",
                  justifyContent: "center",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                {earlierMonthWithSessions && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() =>
                      setSelectedAttendanceMonth(earlierMonthWithSessions)
                    }
                  >
                    Jump to {formatShortYearMonthLabel(earlierMonthWithSessions)}
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setAttendanceMode("all")}
                >
                  Show Full History ({student.sessions.length})
                </button>
              </div>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Date / Time</th>
                    <th>Class</th>
                    <th>Location</th>
                    <th className="text-right">Rate</th>
                    <th className="text-right">Duration</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleSessions.map((sess) => (
                    <tr key={sess.id}>
                      <td className="tabular">{formatDateTime(sess.datetime)}</td>
                      <td>
                        <strong>
                          {sess.title ?? sess.className ?? "Deleted class"}
                        </strong>
                        {sess.classType ? (
                          <span className="sub-text">
                            {sess.className &&
                            sess.title &&
                            sess.title !== sess.className
                              ? `${sess.className} · ${sess.classType}`
                              : sess.classType}
                          </span>
                        ) : sess.classId === null && sess.className ? (
                          <span className="sub-text">
                            {sess.title && sess.title !== sess.className
                              ? `${sess.className} · deleted class`
                              : "deleted class"}
                          </span>
                        ) : sess.classId === null && sess.title ? (
                          <span className="sub-text">irregular</span>
                        ) : null}
                      </td>
                      <td>
                        {sess.classLocation ? (
                          <span
                            className={`badge ${
                              sess.classLocation === "online"
                                ? "badge-info"
                                : "badge-neutral"
                            }`}
                          >
                            {sess.classLocation}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="text-right tabular">
                        <strong>
                          {formatCurrency(sess.effectiveRatePerStudent)}
                        </strong>
                        {sess.pricePerStudentOverride !== null && (
                          <span
                            className="badge badge-brass badge-compact"
                            style={{ marginLeft: 4 }}
                          >
                            custom
                          </span>
                        )}
                        <span className="sub-text">
                          {sess.students.length} student
                          {sess.students.length === 1 ? "" : "s"}
                        </span>
                      </td>
                      <td className="text-right tabular">
                        {sess.effectiveDuration
                          ? `${sess.effectiveDuration} min`
                          : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        )}

        {/* Payment History Card (Active View) */}
        {student.isActive && (
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">
                {student.household
                  ? "Household Payment History"
                  : "Payment History"}
              </h2>
              <p className="card-subtitle tabular" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span>
                  Paid: <strong>{formatCurrency(student.totalPaid)}</strong>
                </span>
                <span>·</span>
                <span>
                  {student.household && student.household.students.length > 1
                    ? "Household Charged: "
                    : "Charged: "}
                  <strong>{formatCurrency(student.totalCharged)}</strong>
                </span>
                {student.household && student.household.students.length > 1 && (
                  <>
                    <span>·</span>
                    <span>
                      {student.name}:{" "}
                      <strong>{formatCurrency(student.studentTotalCharged)}</strong>
                    </span>
                  </>
                )}
                {(() => {
                  const status = getBalanceStatus(student.currentBalance);
                  if (status === "owes") {
                    return (
                      <span className="badge badge-err badge-compact">
                        Owes {formatCurrency(Math.abs(student.currentBalance))}
                      </span>
                    );
                  }
                  if (status === "overpaid") {
                    return (
                      <span className="badge badge-green badge-compact">
                        Overpaid {formatCurrency(student.currentBalance)}
                      </span>
                    );
                  }
                  return (
                    <span className="badge badge-neutral badge-compact">
                      Settled
                    </span>
                  );
                })()}
              </p>
            </div>
            <Link
              href={
                student.household
                  ? `/payments?household=${student.household.id}`
                  : "/payments"
              }
              className="btn btn-secondary btn-sm"
            >
              Monthly Statement →
            </Link>
          </div>
          {!student.household ? (
            <div className="empty-state">
              <p className="empty-state-desc" style={{ marginBottom: 0 }}>
                Assign a household above to record and view parent payments.
              </p>
            </div>
          ) : (
            <>
              {student.payments.length === 0 ? (
                <div className="empty-state">
                  <p className="empty-state-desc" style={{ marginBottom: 0 }}>
                    No payments recorded for {student.household.label} yet.
                  </p>
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Date / Time</th>
                        <th>Paid By</th>
                        <th>Source</th>
                        <th className="text-right">Amount</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {student.payments.map((p) => (
                        <tr key={p.id}>
                          <td className="tabular">
                            {formatDateTime(p.datetime)}
                            {p.note && <span className="sub-text">{p.note}</span>}
                          </td>
                          <td>{p.payerName || "—"}</td>
                          <td>
                            <span className="badge badge-neutral">{p.source}</span>
                          </td>
                          <td className="text-right tabular">
                            <strong>{formatCurrency(p.amount)}</strong>
                          </td>
                          <td className="text-right">
                            <button
                              type="button"
                              className="btn-icon-danger"
                              aria-label="Delete payment"
                              title="Delete payment"
                              disabled={busy}
                              onClick={() => deletePayment(p.id)}
                            >
                              ×
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <form className="inline-form-row" onSubmit={addPayment}>
                <div className="form-field" style={{ maxWidth: 120 }}>
                  <label htmlFor="pay-amt" className="form-label">
                    Amount ($)
                  </label>
                  <input
                    id="pay-amt"
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    className="input tabular"
                    placeholder="100.00"
                    value={paymentAmount}
                    onChange={(e) => setPaymentAmount(e.target.value)}
                  />
                </div>
                <div className="form-field" style={{ minWidth: 140 }}>
                  <label htmlFor="pay-payer" className="form-label">
                    Paid By
                  </label>
                  <input
                    id="pay-payer"
                    type="text"
                    maxLength={120}
                    list="student-pay-parent-options"
                    className="input"
                    placeholder={student.household.parentNames[0] || "Parent"}
                    value={paymentPayerName}
                    onChange={(e) => setPaymentPayerName(e.target.value)}
                  />
                  <datalist id="student-pay-parent-options">
                    {student.household.parentNames.map((pn) => (
                      <option key={pn} value={pn} />
                    ))}
                  </datalist>
                </div>
                <div className="form-field" style={{ maxWidth: 120 }}>
                  <label htmlFor="pay-src" className="form-label">
                    Source
                  </label>
                  <select
                    id="pay-src"
                    className="select"
                    value={paymentSource}
                    onChange={(e) =>
                      setPaymentSource(e.target.value as PaymentSource)
                    }
                  >
                    {PAYMENT_SOURCES.map((src) => (
                      <option key={src} value={src}>
                        {src}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-field" style={{ minWidth: 180 }}>
                  <label htmlFor="pay-dt" className="form-label">
                    Date & Time
                  </label>
                  <input
                    id="pay-dt"
                    type="datetime-local"
                    className="input tabular"
                    required
                    value={paymentDateTime}
                    onChange={(e) => setPaymentDateTime(e.target.value)}
                  />
                </div>
                <div className="form-field" style={{ minWidth: 140 }}>
                  <label htmlFor="pay-note" className="form-label">
                    Note (optional)
                  </label>
                  <input
                    id="pay-note"
                    type="text"
                    maxLength={240}
                    className="input"
                    placeholder="Optional memo"
                    value={paymentNote}
                    onChange={(e) => setPaymentNote(e.target.value)}
                  />
                </div>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  Record
                </button>
              </form>
            </>
          )}
        </section>
        )}
      </div>

      {/* Collapsed Historical Attendance & Payments for Inactive Students */}
      {!student.isActive && hasHistoryData && (
        <section className="card" style={{ marginTop: 20 }}>
          <button
            type="button"
            className={`collapsible-header${
              historyOpen ? " collapsible-header-open" : ""
            }`}
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen((prev) => !prev)}
          >
            <span className="collapsible-left">
              <span
                className={`collapsible-chevron${
                  historyOpen ? " collapsible-chevron-open" : ""
                }`}
                aria-hidden="true"
              >
                ▸
              </span>
              <span className="card-title">
                Historical Attendance &amp; Payments
              </span>
            </span>
            <span
              className="collapsible-meta tabular"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <span>
                {student.sessions.length} session
                {student.sessions.length === 1 ? "" : "s"} ·{" "}
                {student.payments.length} payment
                {student.payments.length === 1 ? "" : "s"}
              </span>
              {(() => {
                const status = getBalanceStatus(student.currentBalance);
                if (status === "owes") {
                  return (
                    <span className="badge badge-err badge-compact">
                      Owes {formatCurrency(Math.abs(student.currentBalance))}
                    </span>
                  );
                }
                if (status === "overpaid") {
                  return (
                    <span className="badge badge-green badge-compact">
                      Overpaid {formatCurrency(student.currentBalance)}
                    </span>
                  );
                }
                return null;
              })()}
            </span>
          </button>

          {historyOpen && (
            <div className="collapsible-body">
              <div className="detail-grid" style={{ marginTop: 0 }}>
                <section className="card">
                  <div className="card-header">
                    <div>
                      <h3 className="card-title">Attendance History</h3>
                      <p className="card-subtitle tabular">
                        {student.sessions.length} session
                        {student.sessions.length === 1 ? "" : "s"} attended
                      </p>
                    </div>
                  </div>
                  {student.sessions.length === 0 ? (
                    <div className="empty-state">
                      <p className="empty-state-desc" style={{ marginBottom: 0 }}>
                        No sessions logged for this student.
                      </p>
                    </div>
                  ) : (
                    <div className="table-wrap">
                      <table className="table">
                        <thead>
                          <tr>
                            <th>Date / Time</th>
                            <th>Class</th>
                            <th className="text-right">Rate</th>
                            <th className="text-right">Duration</th>
                          </tr>
                        </thead>
                        <tbody>
                          {student.sessions.map((sess) => (
                            <tr key={sess.id}>
                              <td className="tabular">
                                {formatDateTime(sess.datetime)}
                              </td>
                              <td>
                                <strong>
                                  {sess.title ?? sess.className ?? "Deleted class"}
                                </strong>
                                {sess.classLocation && (
                                  <span className="sub-text">
                                    {sess.classLocation}
                                  </span>
                                )}
                              </td>
                              <td className="text-right tabular">
                                <strong>
                                  {formatCurrency(sess.effectiveRatePerStudent)}
                                </strong>
                              </td>
                              <td className="text-right tabular">
                                {sess.effectiveDuration
                                  ? `${sess.effectiveDuration} min`
                                  : "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                <section className="card">
                  <div className="card-header">
                    <div>
                      <h3 className="card-title">
                        {student.household
                          ? "Household Payment History"
                          : "Payment History"}
                      </h3>
                      <p
                        className="card-subtitle tabular"
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          flexWrap: "wrap",
                        }}
                      >
                        <span>
                          Paid: <strong>{formatCurrency(student.totalPaid)}</strong>
                        </span>
                        <span>·</span>
                        <span>
                          Charged:{" "}
                          <strong>{formatCurrency(student.totalCharged)}</strong>
                        </span>
                      </p>
                    </div>
                    <Link
                      href={
                        student.household
                          ? `/payments?household=${student.household.id}`
                          : "/payments"
                      }
                      className="btn btn-secondary btn-sm"
                    >
                      Monthly Statement →
                    </Link>
                  </div>
                  {student.payments.length === 0 ? (
                    <div className="empty-state">
                      <p className="empty-state-desc" style={{ marginBottom: 0 }}>
                        No payments recorded.
                      </p>
                    </div>
                  ) : (
                    <div className="table-wrap">
                      <table className="table">
                        <thead>
                          <tr>
                            <th>Date / Time</th>
                            <th>Paid By</th>
                            <th>Source</th>
                            <th className="text-right">Amount</th>
                          </tr>
                        </thead>
                        <tbody>
                          {student.payments.map((p) => (
                            <tr key={p.id}>
                              <td className="tabular">
                                {formatDateTime(p.datetime)}
                                {p.note && (
                                  <span className="sub-text">{p.note}</span>
                                )}
                              </td>
                              <td>{p.payerName || "—"}</td>
                              <td>
                                <span className="badge badge-neutral">
                                  {p.source}
                                </span>
                              </td>
                              <td className="text-right tabular">
                                <strong>{formatCurrency(p.amount)}</strong>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              </div>
            </div>
          )}
        </section>
      )}

      {overrideModalOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="override-modal-title"
          onClick={() => {
            if (!savingOverride) setOverrideModalOpen(false);
          }}
        >
          <div
            className="modal-panel"
            style={{ maxWidth: 560 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h2 id="override-modal-title" className="modal-title">
                {editingOverrideId !== null
                  ? "Edit Scheduled Class Change"
                  : "Schedule Class Change"}
              </h2>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={savingOverride}
                onClick={() => setOverrideModalOpen(false)}
              >
                Close
              </button>
            </div>
            <form
              onSubmit={saveEnrollmentOverride}
              className="modal-body section-stack"
            >
              {overrideError && (
                <div className="banner banner-err">{overrideError}</div>
              )}

              <div className="form-field">
                <span className="form-label">Change Type</span>
                <div className="preset-row">
                  {(
                    [
                      { value: "switch", label: "Temp Switch" },
                      { value: "add", label: "Temp Add" },
                      { value: "pause", label: "Temp Pause" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={`btn btn-sm ${
                        overrideKind === opt.value
                          ? "btn-primary"
                          : "btn-secondary"
                      }`}
                      onClick={() => handleOverrideKindChange(opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="form-grid">
                {(overrideKind === "switch" || overrideKind === "pause") && (
                  <div className="form-field">
                    <label htmlFor="eo-from-class" className="form-label">
                      {overrideKind === "switch"
                        ? "From Class (paused temporarily)"
                        : "Class to Pause"}
                    </label>
                    <select
                      id="eo-from-class"
                      className="select"
                      value={overrideReplacesClassId}
                      onChange={(e) => {
                        const val = e.target.value;
                        setOverrideReplacesClassId(val);
                        if (
                          overrideKind === "switch" &&
                          overrideClassId === val
                        ) {
                          const alt = student.allClasses.find(
                            (c) => String(c.id) !== val
                          );
                          setOverrideClassId(alt ? String(alt.id) : "");
                        }
                      }}
                    >
                      <option value="">Select class…</option>
                      {(student.baseClasses.length > 0
                        ? [
                            ...student.baseClasses,
                            ...student.allClasses.filter(
                              (c) => !student.baseClassIds.includes(c.id)
                            ),
                          ]
                        : student.allClasses
                      ).map((cls) => (
                        <option key={cls.id} value={cls.id}>
                          {cls.name} ({cls.location})
                          {student.baseClassIds.includes(cls.id)
                            ? ""
                            : " — not regular"}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {(overrideKind === "switch" || overrideKind === "add") && (
                  <div className="form-field">
                    <label htmlFor="eo-to-class" className="form-label">
                      {overrideKind === "switch"
                        ? "To Class (temporary)"
                        : "Class to Add Temporarily"}
                    </label>
                    <select
                      id="eo-to-class"
                      className="select"
                      value={overrideClassId}
                      onChange={(e) => setOverrideClassId(e.target.value)}
                    >
                      <option value="">Select class…</option>
                      {(overrideKind === "add"
                        ? [
                            ...student.allClasses.filter(
                              (c) => !student.baseClassIds.includes(c.id)
                            ),
                            ...student.baseClasses,
                          ]
                        : student.allClasses.filter(
                            (c) => String(c.id) !== overrideReplacesClassId
                          )
                      ).map((cls) => (
                        <option key={cls.id} value={cls.id}>
                          {cls.name} ({cls.location})
                          {overrideKind === "add" &&
                          student.baseClassIds.includes(cls.id)
                            ? " — already regular"
                            : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="form-field">
                  <label htmlFor="eo-start" className="form-label">
                    Start Date (inclusive)
                  </label>
                  <input
                    id="eo-start"
                    type="date"
                    className="input tabular"
                    value={overrideStartDate}
                    onChange={(e) => setOverrideStartDate(e.target.value)}
                    required
                  />
                </div>

                <div className="form-field">
                  <label htmlFor="eo-end" className="form-label">
                    End Date (inclusive)
                  </label>
                  <input
                    id="eo-end"
                    type="date"
                    className="input tabular"
                    value={overrideEndDate}
                    onChange={(e) => setOverrideEndDate(e.target.value)}
                    required
                  />
                </div>

                <div className="form-field form-field-full">
                  <div className="preset-row">
                    <span className="sub-text">Quick range:</span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={() => applyOverridePreset("next_month")}
                    >
                      Next month
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={() => applyOverridePreset("1_week")}
                    >
                      1 week
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={() => applyOverridePreset("4_weeks")}
                    >
                      4 weeks
                    </button>
                  </div>
                </div>

                <div className="form-field form-field-full">
                  <label htmlFor="eo-note" className="form-label">
                    Note (optional)
                  </label>
                  <input
                    id="eo-note"
                    className="input"
                    maxLength={300}
                    placeholder="e.g., Family travel schedule or tournament prep"
                    value={overrideNote}
                    onChange={(e) => setOverrideNote(e.target.value)}
                  />
                </div>
              </div>

              {overrideStartDate &&
                overrideEndDate &&
                overrideStartDate <= overrideEndDate &&
                (() => {
                  const fromName = student.allClasses.find(
                    (c) => String(c.id) === overrideReplacesClassId
                  )?.name;
                  const toName = student.allClasses.find(
                    (c) => String(c.id) === overrideClassId
                  )?.name;
                  const resumeDate = addDaysToIsoDate(overrideEndDate, 1);
                  let previewText = "";
                  if (overrideKind === "switch" && fromName && toName) {
                    previewText = `From ${formatDateOnly(
                      overrideStartDate
                    )} through ${formatDateOnly(
                      overrideEndDate
                    )}, ${student.name} will attend ${toName} instead of ${fromName}. On ${formatDateOnly(
                      resumeDate
                    )}, they automatically return to ${fromName}.`;
                  } else if (overrideKind === "add" && toName) {
                    previewText = `From ${formatDateOnly(
                      overrideStartDate
                    )} through ${formatDateOnly(
                      overrideEndDate
                    )}, ${student.name} will also attend ${toName} in addition to their regular classes. After ${formatDateOnly(
                      overrideEndDate
                    )}, ${toName} ends automatically.`;
                  } else if (overrideKind === "pause" && fromName) {
                    previewText = `From ${formatDateOnly(
                      overrideStartDate
                    )} through ${formatDateOnly(
                      overrideEndDate
                    )}, ${student.name} will be paused from ${fromName} (other classes stay unchanged). On ${formatDateOnly(
                      resumeDate
                    )}, they automatically return to ${fromName}.`;
                  }
                  if (!previewText) return null;
                  return (
                    <div className="enrollment-preview-box">{previewText}</div>
                  );
                })()}

              <div className="form-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={savingOverride}
                  onClick={() => setOverrideModalOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={savingOverride}
                >
                  {savingOverride
                    ? "Saving…"
                    : editingOverrideId !== null
                      ? "Save Changes"
                      : "Schedule Change"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {addClassModalOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-regular-class-modal-title"
          onClick={() => {
            if (!addingClass) setAddClassModalOpen(false);
          }}
        >
          <div
            className="modal-panel"
            style={{ maxWidth: 460 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h2 id="add-regular-class-modal-title" className="modal-title">
                Add Regular Class
              </h2>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={addingClass}
                onClick={() => setAddClassModalOpen(false)}
              >
                Close
              </button>
            </div>
            <form
              onSubmit={handleAddRegularClass}
              className="modal-body section-stack"
            >
              {addClassError && (
                <div className="banner banner-err">{addClassError}</div>
              )}
              <div className="form-field">
                <label htmlFor="add-regular-class-select" className="form-label">
                  Class
                </label>
                <select
                  id="add-regular-class-select"
                  className="select"
                  value={addClassId}
                  onChange={(e) => setAddClassId(e.target.value)}
                  required
                >
                  <option value="">Select class…</option>
                  {availableClassesToAdd.map((cls) => (
                    <option key={cls.id} value={cls.id}>
                      {cls.name} ({cls.location}) ·{" "}
                      {formatClassSchedulesSummary(cls.schedules)}
                    </option>
                  ))}
                </select>
                <p className="form-hint">
                  Permanently enrolls {student.name} in this class until
                  removed.
                </p>
              </div>
              <div className="form-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={addingClass}
                  onClick={() => setAddClassModalOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={addingClass || !addClassId}
                >
                  {addingClass ? "Adding…" : "Add Class"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
