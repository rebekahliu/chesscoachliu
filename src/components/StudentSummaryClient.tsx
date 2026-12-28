"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import DbBanner from "@/components/DbBanner";
import CityField, {
  normalizeExistingCities,
  resolveCanonicalCity,
} from "@/components/CityField";
import {
  getEnrollmentOverrideStatus,
  isDateInRange,
} from "@/lib/enrollments";
import {
  compareStudentsForSync,
  computeAge,
  formatCompactRelativeAge,
  formatCompactSupplementMonth,
  formatDateOnly,
  formatPacificDateTime,
  formatProvisionalTag,
  formatShortDate,
  formatShortSyncError,
  formatSupplementMonth,
  getGradeSortKey,
  getRatingRecencyTier,
  getSyncFreshnessTier,
} from "@/lib/format";
import {
  formatIsoDateShort,
  getCurrentPacificTime,
} from "@/lib/pacific-time";
import {
  STUDENT_GRADE_SUGGESTIONS,
  type ClassDto,
  type DatabaseStatus,
  type RatingSyncResultDto,
  type RatingSyncStreamEvent,
  type StudentGender,
  type StudentSummaryDto,
  type StudentSyncLivePatch,
} from "@/lib/types";

interface Props {
  dbStatus: DatabaseStatus;
  initialStudents: StudentSummaryDto[];
  classes: ClassDto[];
  renderedAt: string;
}

type SortKey =
  | "name"
  | "age"
  | "grade"
  | "city"
  | "startDate"
  | "startingRating"
  | "uscfLive"
  | "uscfLastEventDate"
  | "totalChange"
  | "uscfChange"
  | "uscfOfficial"
  | "chessCom"
  | "chessComChange"
  | "classes";
type SortDir = "asc" | "desc";

interface LatestUscfChange {
  isOfficialFallback: boolean;
  rating: number;
  delta: number | null;
  recordedAt: string;
  recordedAtMs: number;
}

function getStudentLatestUscfChange(
  student: StudentSummaryDto
): LatestUscfChange | null {
  const snap = student.latestUscfCurrent ?? student.latestUscfOfficial;
  if (!snap) return null;
  const ms = Date.parse(snap.recordedAt);
  if (Number.isNaN(ms)) return null;
  return {
    isOfficialFallback: student.latestUscfCurrent === null,
    rating: snap.rating,
    delta: snap.delta,
    recordedAt: snap.recordedAt,
    recordedAtMs: ms,
  };
}

interface LatestChessComChange {
  rating: number;
  delta: number | null;
  recordedAt: string;
  recordedAtMs: number;
}

function getStudentLatestChessComChange(
  student: StudentSummaryDto
): LatestChessComChange | null {
  const snap = student.latestChessCom;
  if (!snap) return null;
  const ms = Date.parse(snap.recordedAt);
  if (Number.isNaN(ms)) return null;
  return {
    rating: snap.rating,
    delta: snap.delta,
    recordedAt: snap.recordedAt,
    recordedAtMs: ms,
  };
}

interface StudentFormState {
  name: string;
  gender: StudentGender | "";
  isActive: boolean;
  uscfId: string;
  chessComId: string;
  startDate: string;
  startingRating: string;
  birthday: string;
  grade: string;
  city: string;
  classIds: number[];
}

const EMPTY_FORM: StudentFormState = {
  name: "",
  gender: "",
  isActive: true,
  uscfId: "",
  chessComId: "",
  startDate: "",
  startingRating: "",
  birthday: "",
  grade: "",
  city: "",
  classIds: [],
};

function DeltaBadge({
  delta,
  comparisonLabel = "previous rating",
}: {
  delta: number | null;
  comparisonLabel?: string;
}) {
  if (delta === null) return null;
  if (delta > 0) {
    return (
      <span
        className="delta delta-up tabular"
        title={`Up ${delta} from ${comparisonLabel}`}
      >
        ▲ +{delta}
      </span>
    );
  }
  if (delta < 0) {
    return (
      <span
        className="delta delta-down tabular"
        title={`Down ${Math.abs(delta)} from ${comparisonLabel}`}
      >
        ▼ −{Math.abs(delta)}
      </span>
    );
  }
  return (
    <span
      className="delta delta-flat tabular"
      title={`No change from ${comparisonLabel}`}
    >
      0
    </span>
  );
}

function RatingAgeTag({
  recordedAt,
  nowMs,
  label = "Last changed",
}: {
  recordedAt: string;
  nowMs: number;
  label?: string;
}) {
  const age = formatCompactRelativeAge(recordedAt, nowMs);
  const tier = getRatingRecencyTier(recordedAt, nowMs);
  if (!age || !tier) return null;
  return (
    <span
      className={`rating-age-tag rating-age-${tier} tabular`}
      title={`${label}: ${formatPacificDateTime(recordedAt)}`}
    >
      {age}
    </span>
  );
}

function getGenderRowClass(gender: StudentGender | null): string {
  if (gender === "male") return "row-gender-male";
  if (gender === "female") return "row-gender-female";
  return "row-gender-unset";
}

function getUscfProfileInfo(uscfId: string | null): {
  memberId: string;
  url: string;
} | null {
  const memberId = uscfId?.trim() || null;
  if (!memberId) return null;
  return {
    memberId,
    url: `https://ratings.uschess.org/player/${encodeURIComponent(memberId)}`,
  };
}

function formatCompactOverrideRange(
  startDate: string,
  endDate: string,
  todayYear: string
): string {
  const fmt = (iso: string) => {
    const short = formatIsoDateShort(iso);
    return iso.slice(0, 4) !== todayYear ? `${short}, ${iso.slice(0, 4)}` : short;
  };
  if (startDate === endDate) return fmt(startDate);
  return `${fmt(startDate)} – ${fmt(endDate)}`;
}

function getSortValue(student: StudentSummaryDto, key: SortKey): string | number | null {
  switch (key) {
    case "name":
      return student.name.toLowerCase();
    case "age":
      return computeAge(student.birthday);
    case "grade":
      return getGradeSortKey(student.grade);
    case "city":
      return student.city ? student.city.toLowerCase() : null;
    case "startDate":
      return student.startDate ?? null;
    case "startingRating":
      return student.startingRating ?? null;
    case "uscfLive":
      return student.latestUscfCurrent?.rating ?? null;
    case "uscfLastEventDate":
      return student.uscfLastEventDate ?? null;
    case "totalChange": {
      const currentRating = student.latestUscfCurrent?.rating ?? null;
      if (student.startingRating === null || currentRating === null) return null;
      return currentRating - student.startingRating;
    }
    case "uscfOfficial":
      return student.latestUscfOfficial?.rating ?? null;
    case "chessCom":
      return student.latestChessCom?.rating ?? null;
    case "chessComChange":
      return getStudentLatestChessComChange(student)?.recordedAtMs ?? null;
    case "uscfChange":
      return getStudentLatestUscfChange(student)?.recordedAtMs ?? null;
    case "classes": {
      const sortSource =
        student.baseClasses.length > 0 ? student.baseClasses : student.classes;
      if (sortSource.length === 0) return null;
      return sortSource
        .map((c) => c.name.toLowerCase())
        .sort((a, b) => a.localeCompare(b))
        .join(", ");
    }
  }
}

export default function StudentSummaryClient({
  dbStatus,
  initialStudents,
  classes,
  renderedAt,
}: Props) {
  const router = useRouter();
  const dbReady = dbStatus.status === "connected";

  const [lastSyncedAtByView, setLastSyncedAtByView] = useState<{
    active: string | null;
    inactive: string | null;
  }>({ active: null, inactive: null });
  const [referenceNowMs, setReferenceNowMs] = useState(() =>
    Date.parse(renderedAt)
  );
  const nowMs = Number.isFinite(referenceNowMs)
    ? referenceNowMs
    : Date.parse(renderedAt);

  const [statusView, setStatusView] = useState<"active" | "inactive">("active");
  const lastSyncedAt = lastSyncedAtByView[statusView];
  const [search, setSearch] = useState("");
  const [classFilter, setClassFilter] = useState<string>("all");
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState<StudentFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [liveSyncState, setLiveSyncState] = useState<{
    source: StudentSummaryDto[];
    patches: Record<number, StudentSyncLivePatch>;
  }>({ source: initialStudents, patches: {} });
  const activeLivePatches = useMemo(
    () =>
      liveSyncState.source === initialStudents ? liveSyncState.patches : {},
    [liveSyncState, initialStudents]
  );
  const studentsList = useMemo(() => {
    const patchIds = Object.keys(activeLivePatches);
    if (patchIds.length === 0) return initialStudents;
    return initialStudents.map((student) => {
      const patch = activeLivePatches[student.id];
      if (!patch) return student;
      return {
        ...student,
        ...("uscfSyncedAt" in patch
          ? { uscfSyncedAt: patch.uscfSyncedAt ?? null }
          : {}),
        ...("chessComSyncedAt" in patch
          ? { chessComSyncedAt: patch.chessComSyncedAt ?? null }
          : {}),
        ...("uscfSyncError" in patch
          ? { uscfSyncError: patch.uscfSyncError ?? null }
          : {}),
        ...("chessComSyncError" in patch
          ? { chessComSyncError: patch.chessComSyncError ?? null }
          : {}),
        ...("uscfLastEventDate" in patch
          ? { uscfLastEventDate: patch.uscfLastEventDate ?? null }
          : {}),
        latestUscfRating: patch.latestUscfRating,
        latestUscfCurrent: patch.latestUscfCurrent,
        latestUscfOfficial: patch.latestUscfOfficial,
        upcomingUscfOfficial: patch.upcomingUscfOfficial,
        latestChessCom: patch.latestChessCom,
        latestChessComRating: patch.latestChessComRating,
        latestStanding: patch.latestStanding,
      };
    });
  }, [initialStudents, activeLivePatches]);

  const [syncing, setSyncing] = useState(false);
  const [syncProgress, setSyncProgress] = useState<{
    completed: number;
    total: number;
  } | null>(null);
  const syncAbortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    return () => {
      syncAbortRef.current?.abort();
    };
  }, []);
  const [showSyncErrors, setShowSyncErrors] = useState(false);
  const [syncNotice, setSyncNotice] = useState<{
    tone: "ok" | "warn";
    message: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const activeStudents = useMemo(
    () => studentsList.filter((s) => s.isActive),
    [studentsList]
  );
  const existingCities = useMemo(
    () => normalizeExistingCities(studentsList.map((s) => s.city)),
    [studentsList]
  );
  const inactiveStudents = useMemo(
    () => studentsList.filter((s) => !s.isActive),
    [studentsList]
  );
  const { classCountsById, unassignedActiveCount } = useMemo(() => {
    const counts = new Map<number, number>();
    let unassigned = 0;
    for (const s of activeStudents) {
      const unionIds = new Set<number>([...s.baseClassIds, ...s.classIds]);
      if (unionIds.size === 0) {
        unassigned++;
      } else {
        for (const cid of unionIds) {
          counts.set(cid, (counts.get(cid) ?? 0) + 1);
        }
      }
    }
    return { classCountsById: counts, unassignedActiveCount: unassigned };
  }, [activeStudents]);
  const viewStudents =
    statusView === "active" ? activeStudents : inactiveStudents;

  const {
    hasAnyUscfId,
    hasAnyChessComId,
    latestUscfSyncedAt,
    latestChessComSyncedAt,
  } = useMemo(() => {
    let anyUscf = false;
    let anyChessCom = false;
    let uscfMax: string | null = null;
    let chessComMax: string | null = null;
    for (const s of viewStudents) {
      if (s.uscfId || s.uscfSyncedAt) anyUscf = true;
      if (
        s.uscfSyncedAt &&
        (!uscfMax || Date.parse(s.uscfSyncedAt) > Date.parse(uscfMax))
      ) {
        uscfMax = s.uscfSyncedAt;
      }
      if (s.isActive) {
        if (s.chessComId || s.chessComSyncedAt) anyChessCom = true;
        if (
          s.chessComSyncedAt &&
          (!chessComMax ||
            Date.parse(s.chessComSyncedAt) > Date.parse(chessComMax))
        ) {
          chessComMax = s.chessComSyncedAt;
        }
      }
    }
    return {
      hasAnyUscfId: anyUscf,
      hasAnyChessComId: anyChessCom,
      latestUscfSyncedAt: uscfMax,
      latestChessComSyncedAt: chessComMax,
    };
  }, [viewStudents]);

  const effectiveUscfSyncedAt = useMemo(() => {
    if (lastSyncedAt && latestUscfSyncedAt) {
      return Date.parse(lastSyncedAt) >= Date.parse(latestUscfSyncedAt)
        ? lastSyncedAt
        : latestUscfSyncedAt;
    }
    return lastSyncedAt ?? latestUscfSyncedAt;
  }, [lastSyncedAt, latestUscfSyncedAt]);

  const effectiveChessComSyncedAt = useMemo(() => {
    if (lastSyncedAt && latestChessComSyncedAt) {
      return Date.parse(lastSyncedAt) >= Date.parse(latestChessComSyncedAt)
        ? lastSyncedAt
        : latestChessComSyncedAt;
    }
    return lastSyncedAt ?? latestChessComSyncedAt;
  }, [lastSyncedAt, latestChessComSyncedAt]);

  const syncErrors = useMemo(() => {
    const items: Array<{
      studentId: number;
      studentName: string;
      provider: "USCF" | "chess.com";
      message: string;
    }> = [];
    for (const s of viewStudents) {
      if (s.uscfSyncError) {
        items.push({
          studentId: s.id,
          studentName: s.name,
          provider: "USCF",
          message: s.uscfSyncError,
        });
      }
      if (s.isActive && s.chessComSyncError) {
        items.push({
          studentId: s.id,
          studentName: s.name,
          provider: "chess.com",
          message: s.chessComSyncError,
        });
      }
    }
    return items;
  }, [viewStudents]);

  const uscfErrorCount = useMemo(
    () => syncErrors.filter((e) => e.provider === "USCF").length,
    [syncErrors]
  );
  const chessComErrorCount = useMemo(
    () => syncErrors.filter((e) => e.provider === "chess.com").length,
    [syncErrors]
  );

  const latestUscfSyncedMs = latestUscfSyncedAt
    ? Date.parse(latestUscfSyncedAt)
    : null;
  const latestChessComSyncedMs = latestChessComSyncedAt
    ? Date.parse(latestChessComSyncedAt)
    : null;

  const globalLatestUscfChange = useMemo(() => {
    let best: (LatestUscfChange & { studentName: string }) | null = null;
    for (const s of viewStudents) {
      const change = getStudentLatestUscfChange(s);
      if (!change) continue;
      if (!best || change.recordedAtMs > best.recordedAtMs) {
        best = { ...change, studentName: s.name };
      }
    }
    return best;
  }, [viewStudents]);

  const filteredStudents = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = viewStudents.filter((s) => {
      if (statusView === "active") {
        if (classFilter === "unassigned") {
          if (s.baseClassIds.length !== 0 || s.classIds.length !== 0) {
            return false;
          }
        } else if (classFilter !== "all") {
          const cid = Number(classFilter);
          if (!s.baseClassIds.includes(cid) && !s.classIds.includes(cid)) {
            return false;
          }
        }
      }
      if (!q) return true;
      const matchesGradeOrCity =
        (s.grade?.toLowerCase().includes(q) ?? false) ||
        (s.city?.toLowerCase().includes(q) ?? false);
      if (statusView === "inactive") {
        return (
          s.name.toLowerCase().includes(q) ||
          matchesGradeOrCity ||
          (s.uscfId?.toLowerCase().includes(q) ?? false)
        );
      }
      return (
        s.name.toLowerCase().includes(q) ||
        matchesGradeOrCity ||
        (s.uscfId?.toLowerCase().includes(q) ?? false) ||
        (s.chessComId?.toLowerCase().includes(q) ?? false)
      );
    });

    return [...filtered].sort((a, b) => {
      const av = getSortValue(a, sortKey);
      const bv = getSortValue(b, sortKey);
      if (av === null && bv === null) return a.name.localeCompare(b.name);
      if (av === null) return 1;
      if (bv === null) return -1;
      let cmp = 0;
      if (typeof av === "string" && typeof bv === "string") {
        cmp = av.localeCompare(bv);
      } else {
        cmp = Number(av) - Number(bv);
      }
      if (cmp === 0) return a.name.localeCompare(b.name);
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [
    viewStudents,
    statusView,
    search,
    classFilter,
    sortKey,
    sortDir,
  ]);

  function switchStatusView(nextView: "active" | "inactive") {
    setStatusView(nextView);
    if (nextView === "inactive") {
      setClassFilter("all");
      if (
        sortKey !== "name" &&
        sortKey !== "startDate" &&
        sortKey !== "startingRating" &&
        sortKey !== "uscfLive" &&
        sortKey !== "uscfLastEventDate" &&
        sortKey !== "totalChange"
      ) {
        setSortKey("name");
        setSortDir("asc");
      }
    } else if (
      sortKey === "totalChange" ||
      sortKey === "startDate" ||
      sortKey === "uscfLastEventDate"
    ) {
      setSortKey("name");
      setSortDir("asc");
    }
  }

  function toggleClassFilter(value: string) {
    setClassFilter((prev) => (prev === value ? "all" : value));
  }

  function handleSort(nextKey: SortKey) {
    if (sortKey === nextKey) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(nextKey);
      setSortDir(
        nextKey === "name" ||
          nextKey === "grade" ||
          nextKey === "city" ||
          nextKey === "classes"
          ? "asc"
          : "desc"
      );
    }
  }

  function sortIndicator(key: SortKey): string {
    if (sortKey !== key) return "";
    return sortDir === "asc" ? " ↑" : " ↓";
  }

  function openAddModal() {
    setError(null);
    setForm(EMPTY_FORM);
    setModalOpen(true);
  }

  function toggleClass(classId: number) {
    setForm((prev) => ({
      ...prev,
      classIds: prev.classIds.includes(classId)
        ? prev.classIds.filter((id) => id !== classId)
        : [...prev.classIds, classId],
    }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);

    const trimmedStartingRating = form.startingRating.trim();
    const parsedStartingRating =
      trimmedStartingRating === "" ? null : Number(trimmedStartingRating);

    const payload: Record<string, unknown> = {
      name: form.name.trim(),
      gender: form.gender || null,
      isActive: form.isActive,
      uscfId: form.uscfId.trim() || null,
      chessComId: form.isActive ? form.chessComId.trim() || null : null,
      startDate: form.startDate || null,
      startingRating: parsedStartingRating,
      birthday: form.birthday || null,
      grade: form.grade.trim() || null,
      city: resolveCanonicalCity(form.city, existingCities),
      classIds: form.isActive ? form.classIds : [],
    };

    try {
      const res = await fetch("/api/students", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to save student.");
        return;
      }
      setModalOpen(false);
      router.refresh();
    } catch {
      setError("Network error while saving student.");
    } finally {
      setSaving(false);
    }
  }

  function applyStudentSyncPatch(patch: StudentSyncLivePatch) {
    setLiveSyncState((prev) => ({
      source: initialStudents,
      patches: {
        ...(prev.source === initialStudents ? prev.patches : {}),
        [patch.studentId]: patch,
      },
    }));
  }

  async function handleSyncAllRatings() {
    const targetStatus = statusView;
    const eligibleStudents = studentsList
      .filter((s) =>
        targetStatus === "inactive"
          ? !s.isActive && Boolean(s.uscfId?.trim())
          : s.isActive &&
            (Boolean(s.uscfId?.trim()) || Boolean(s.chessComId?.trim()))
      )
      .sort(compareStudentsForSync);

    if (eligibleStudents.length === 0) {
      setSyncNotice({
        tone: "warn",
        message:
          targetStatus === "inactive"
            ? "No inactive students have a USCF ID configured yet."
            : "No active students have a USCF ID or chess.com ID configured yet.",
      });
      return;
    }

    const total = eligibleStudents.length;
    const CHUNK_SIZE = 20;
    const chunks: number[][] = [];
    for (let i = 0; i < eligibleStudents.length; i += CHUNK_SIZE) {
      chunks.push(eligibleStudents.slice(i, i + CHUNK_SIZE).map((s) => s.id));
    }

    const controller = new AbortController();
    syncAbortRef.current = controller;

    setSyncing(true);
    setSyncProgress({ completed: 0, total });
    setSyncNotice(null);
    setError(null);

    let completedTotal = 0;
    let succeededTotal = 0;
    let failedTotal = 0;
    let insertedTotal = 0;
    let updatedTotal = 0;
    const failedItems: string[] = [];
    let rateLimited = false;
    let wasAborted = false;
    let probedTopReportDate: string | null | undefined = undefined;

    try {
      for (const chunkIds of chunks) {
        if (controller.signal.aborted) {
          wasAborted = true;
          break;
        }

        const payload: {
          status: "active" | "inactive";
          studentIds: number[];
          stream: boolean;
          latestPublishedTopReportDate?: string | null;
        } = {
          status: targetStatus,
          studentIds: chunkIds,
          stream: true,
        };
        if (probedTopReportDate !== undefined) {
          payload.latestPublishedTopReportDate = probedTopReportDate;
        }

        const res = await fetch("/api/ratings/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as Partial<RatingSyncResultDto> & {
            error?: string;
          };
          setError(data.error ?? "Failed to sync ratings.");
          return;
        }

        if (!res.body) {
          setError("Streaming response was not available.");
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let chunkSummary: RatingSyncResultDto | null = null;
        let streamError: string | null = null;

        const handleEventLine = (line: string) => {
          const trimmed = line.trim();
          if (!trimmed) return;
          const evt = JSON.parse(trimmed) as RatingSyncStreamEvent;
          if (evt.type === "start") {
            probedTopReportDate = evt.latestPublishedTopReportDate;
            setLastSyncedAtByView((prev) => ({
              ...prev,
              [targetStatus]: evt.syncedAt,
            }));
            const syncedMs = Date.parse(evt.syncedAt);
            if (Number.isFinite(syncedMs)) {
              setReferenceNowMs(syncedMs);
            }
          } else if (evt.type === "student") {
            applyStudentSyncPatch(evt.patch);
            completedTotal++;
            setSyncProgress({ completed: completedTotal, total });
            insertedTotal += evt.result.inserted;
            updatedTotal += evt.result.updated;
            if (
              evt.result.status === "error" ||
              evt.result.status === "partial"
            ) {
              failedTotal++;
              const failedSources: string[] = [];
              if (evt.result.uscfError) failedSources.push("USCF");
              if (evt.result.chessComError) failedSources.push("chess.com");
              failedItems.push(
                failedSources.length > 0
                  ? `${evt.result.studentName} (${failedSources.join(", ")})`
                  : evt.result.studentName
              );
            } else {
              succeededTotal++;
            }
            const stamp = evt.patch.uscfSyncedAt ?? evt.patch.chessComSyncedAt;
            if (stamp) {
              setLastSyncedAtByView((prev) => ({
                ...prev,
                [targetStatus]: stamp,
              }));
              const stampMs = Date.parse(stamp);
              if (Number.isFinite(stampMs)) {
                setReferenceNowMs(stampMs);
              }
            }
          } else if (evt.type === "done") {
            chunkSummary = evt.summary;
          } else if (evt.type === "error") {
            streamError = evt.error;
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            handleEventLine(line);
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) {
          handleEventLine(buffer);
        }

        if (streamError) {
          setError(streamError);
          return;
        }
        if (chunkSummary && (chunkSummary as RatingSyncResultDto).rateLimited) {
          rateLimited = true;
          break;
        }
      }

      const remaining = Math.max(0, total - completedTotal);
      if (rateLimited) {
        setSyncNotice({
          tone: "warn",
          message: `Synced ${completedTotal}/${total} ${targetStatus} students before USCF rate-limited requests. Already-synced ratings are saved and shown below — wait ~1 minute and click Sync Ratings to resume the remaining ${remaining}.`,
        });
      } else if (wasAborted) {
        setSyncNotice({
          tone: "warn",
          message: `Stopped after syncing ${completedTotal}/${total} ${targetStatus} students (already-synced ratings are saved and shown below).`,
        });
      } else if (failedTotal > 0) {
        setSyncNotice({
          tone: "warn",
          message: `Synced ${succeededTotal}/${total} ${targetStatus} students: ${insertedTotal} new, ${updatedTotal} updated. Failed: ${failedItems.join(", ")}.`,
        });
      } else {
        setSyncNotice({
          tone: "ok",
          message:
            insertedTotal === 0 && updatedTotal === 0
              ? `Synced ${total} ${targetStatus} student${total === 1 ? "" : "s"} — all ratings are already up to date.`
              : `Synced ${total} ${targetStatus} student${total === 1 ? "" : "s"}: ${insertedTotal} new rating${insertedTotal === 1 ? "" : "s"}, ${updatedTotal} updated.`,
        });
      }
      router.refresh();
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        setSyncNotice({
          tone: "warn",
          message: `Stopped after syncing ${completedTotal}/${total} ${targetStatus} students (already-synced ratings are saved and shown below).`,
        });
        router.refresh();
      } else {
        setError("Network error while syncing ratings.");
      }
    } finally {
      if (syncAbortRef.current === controller) {
        syncAbortRef.current = null;
      }
      setSyncing(false);
      setSyncProgress(null);
    }
  }

  return (
    <div>
      <div className="page-header page-header-compact">
        <div>
          <h1 className="page-title">Students</h1>
          <p className="page-subtitle">
            Rating progress, recent changes, and national standings. Open any
            student profile for full history and payments.
          </p>
          {(hasAnyUscfId ||
            hasAnyChessComId ||
            globalLatestUscfChange ||
            syncErrors.length > 0) &&
            (() => {
              const formatAgeAgo = (iso: string) => {
                const age = formatCompactRelativeAge(iso, nowMs);
                return age === null ? "" : age === "now" ? "just now" : `${age} ago`;
              };
              const uscfTier =
                uscfErrorCount > 0
                  ? "err"
                  : effectiveUscfSyncedAt
                    ? (getSyncFreshnessTier(effectiveUscfSyncedAt, nowMs) ??
                      "older")
                    : "older";
              const chessComTier =
                chessComErrorCount > 0
                  ? "err"
                  : effectiveChessComSyncedAt
                    ? (getSyncFreshnessTier(effectiveChessComSyncedAt, nowMs) ??
                      "older")
                    : "older";
              const changeTier = globalLatestUscfChange
                ? (getRatingRecencyTier(
                    globalLatestUscfChange.recordedAt,
                    nowMs
                  ) ?? "recent")
                : "recent";
              const changeDeltaStr =
                globalLatestUscfChange?.delta !== null &&
                globalLatestUscfChange?.delta !== undefined
                  ? globalLatestUscfChange.delta > 0
                    ? ` (+${globalLatestUscfChange.delta})`
                    : globalLatestUscfChange.delta < 0
                      ? ` (−${Math.abs(globalLatestUscfChange.delta)})`
                      : " (0)"
                  : "";
              return (
                <div className="sync-status-bar tabular">
                  {hasAnyUscfId && (
                    <span
                      className="sync-status-note"
                      title={
                        effectiveUscfSyncedAt
                          ? `USCF last synced: ${formatPacificDateTime(effectiveUscfSyncedAt)} · ${
                              statusView === "inactive"
                                ? "Manual sync only (click Sync Ratings while on the Inactive tab)"
                                : "Daily auto-sync runs at 6:00 AM PT"
                            }`
                          : `USCF has not been synced yet · ${
                              statusView === "inactive"
                                ? "Manual sync only (click Sync Ratings while on the Inactive tab)"
                                : "Daily auto-sync runs at 6:00 AM PT"
                            }`
                      }
                    >
                      <span
                        className={`sync-status-dot sync-status-dot-${uscfTier}`}
                        aria-hidden="true"
                      />
                      <span>
                        {effectiveUscfSyncedAt
                          ? `USCF synced ${formatAgeAgo(effectiveUscfSyncedAt)}`
                          : "USCF not synced yet"}
                      </span>
                    </span>
                  )}
                  {statusView === "active" && hasAnyChessComId && (
                    <span
                      className="sync-status-note"
                      title={
                        effectiveChessComSyncedAt
                          ? `chess.com last synced: ${formatPacificDateTime(effectiveChessComSyncedAt)} · Daily auto-sync runs at 6:00 AM PT`
                          : "chess.com has not been synced yet · Daily auto-sync runs at 6:00 AM PT"
                      }
                    >
                      <span
                        className={`sync-status-dot sync-status-dot-${chessComTier}`}
                        aria-hidden="true"
                      />
                      <span>
                        {effectiveChessComSyncedAt
                          ? `chess.com synced ${formatAgeAgo(effectiveChessComSyncedAt)}`
                          : "chess.com not synced yet"}
                      </span>
                    </span>
                  )}
                  {globalLatestUscfChange && (
                    <span
                      className="sync-status-note"
                      title={`${globalLatestUscfChange.studentName} (${
                        globalLatestUscfChange.isOfficialFallback
                          ? "USCF Official"
                          : "USCF"
                      }: ${globalLatestUscfChange.rating}${changeDeltaStr}) · ${formatPacificDateTime(globalLatestUscfChange.recordedAt)}`}
                    >
                      <span
                        className={`sync-status-dot sync-status-dot-${changeTier}`}
                        aria-hidden="true"
                      />
                      <span>
                        Latest USCF change{" "}
                        {formatAgeAgo(globalLatestUscfChange.recordedAt)}
                      </span>
                    </span>
                  )}
                  {syncErrors.length > 0 && (
                    <button
                      type="button"
                      className="sync-error-pill"
                      onClick={() => setShowSyncErrors((v) => !v)}
                      title="Click to view rating sync error details"
                      aria-expanded={showSyncErrors}
                    >
                      {syncErrors.length} sync{" "}
                      {syncErrors.length === 1 ? "error" : "errors"}{" "}
                      {showSyncErrors ? "▴" : "▾"}
                    </button>
                  )}
                </div>
              );
            })()}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleSyncAllRatings}
            disabled={!dbReady || syncing}
            title={
              statusView === "inactive"
                ? "Sync USCF ratings and standings for inactive students"
                : "Sync USCF and chess.com ratings for active students"
            }
          >
            {syncing
              ? syncProgress
                ? `Syncing ${syncProgress.completed}/${syncProgress.total}…`
                : "Syncing Ratings…"
              : "Sync Ratings"}
          </button>
          {syncing && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => syncAbortRef.current?.abort()}
            >
              Stop
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary"
            onClick={openAddModal}
            disabled={!dbReady}
          >
            + Add Student
          </button>
        </div>
      </div>

      <DbBanner dbStatus={dbStatus} />

      {syncNotice && (
        <div
          className={`banner ${
            syncNotice.tone === "ok" ? "banner-ok" : "banner-warn"
          }`}
          role="status"
        >
          <span>{syncNotice.message}</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setSyncNotice(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {error && !modalOpen && (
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

      {showSyncErrors && syncErrors.length > 0 && (
        <div className="sync-error-panel" role="region" aria-label="Rating sync errors">
          <div className="sync-error-panel-header">
            <strong>
              {syncErrors.length} rating sync{" "}
              {syncErrors.length === 1 ? "error" : "errors"}
            </strong>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setShowSyncErrors(false)}
            >
              Hide
            </button>
          </div>
          <ul className="sync-error-list">
            {syncErrors.map((item) => (
              <li key={`${item.studentId}-${item.provider}`}>
                <Link href={`/students/${item.studentId}`}>
                  {item.studentName}
                </Link>{" "}
                ({item.provider}): {item.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="toolbar toolbar-compact">
        <div className="filter-pills" role="group" aria-label="Student status filter">
          <button
            type="button"
            className={`filter-pill${
              statusView === "active" ? " filter-pill-active" : ""
            }`}
            aria-pressed={statusView === "active"}
            onClick={() => switchStatusView("active")}
          >
            <span>Active</span>
            <span className="filter-pill-count tabular">
              {activeStudents.length}
            </span>
          </button>
          <button
            type="button"
            className={`filter-pill${
              statusView === "inactive" ? " filter-pill-active" : ""
            }`}
            aria-pressed={statusView === "inactive"}
            onClick={() => switchStatusView("inactive")}
          >
            <span>Inactive</span>
            <span className="filter-pill-count tabular">
              {inactiveStudents.length}
            </span>
          </button>
        </div>
        <div className="toolbar-grow">
          <label htmlFor="student-search" className="sr-only">
            Search students
          </label>
          <input
            id="student-search"
            type="search"
            className="input"
            placeholder={
              statusView === "inactive"
                ? "Search by name, city, grade, or USCF ID…"
                : "Search by name, city, grade, USCF ID, or chess.com ID…"
            }
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        {statusView === "active" && (
          <div style={{ minWidth: 165 }}>
            <label htmlFor="class-filter" className="sr-only">
              Filter by class
            </label>
            <select
              id="class-filter"
              className="select"
              value={classFilter}
              onChange={(e) => setClassFilter(e.target.value)}
            >
              <option value="all">All classes</option>
              <option value="unassigned">
                No class ({unassignedActiveCount})
              </option>
              {classes.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.name} ({classCountsById.get(c.id) ?? 0})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      <section className="card">
        {filteredStudents.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-title">
              {studentsList.length === 0
                ? "No students yet"
                : statusView === "inactive" && inactiveStudents.length === 0
                  ? "No inactive students"
                  : "No matching students"}
            </div>
            <p className="empty-state-desc">
              {studentsList.length === 0
                ? dbReady
                  ? "Add your first student to track USCF and chess.com ratings, recent rating changes, and national standings."
                  : "Connect your Neon PostgreSQL database to start tracking students."
                : statusView === "inactive" && inactiveStudents.length === 0
                  ? "Open a student's profile and click Mark Inactive to track only their current USCF rating and USCF standings."
                  : statusView === "inactive"
                    ? "Try clearing your search."
                    : "Try clearing your search or choosing a different class filter."}
            </p>
            {studentsList.length === 0 && dbReady && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={openAddModal}
              >
                + Add First Student
              </button>
            )}
          </div>
        ) : statusView === "inactive" ? (
          <div className="table-wrap">
            <table className="table table-compact">
              <thead>
                <tr>
                  <th>
                    <button
                      type="button"
                      className="th-sort-btn"
                      onClick={() => handleSort("name")}
                    >
                      Student{sortIndicator("name")}
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="th-sort-btn"
                      onClick={() => handleSort("startDate")}
                    >
                      Start Date{sortIndicator("startDate")}
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="th-sort-btn"
                      title="Starting USCF rating when classes began"
                      onClick={() => handleSort("startingRating")}
                    >
                      Starting USCF{sortIndicator("startingRating")}
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="th-sort-btn"
                      onClick={() => handleSort("uscfLive")}
                    >
                      USCF Current{sortIndicator("uscfLive")}
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="th-sort-btn"
                      title="End date of the student's most recent USCF Regular rated tournament"
                      onClick={() => handleSort("uscfLastEventDate")}
                    >
                      Last Played{sortIndicator("uscfLastEventDate")}
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="th-sort-btn"
                      title="Total USCF rating change from starting rating to current rating"
                      onClick={() => handleSort("totalChange")}
                    >
                      Total Change{sortIndicator("totalChange")}
                    </button>
                  </th>
                  <th>USCF Standing</th>
                </tr>
              </thead>
              <tbody>
                {filteredStudents.map((student) => {
                  const live = student.latestUscfCurrent;
                  const totalChange =
                    live && student.startingRating !== null
                      ? live.rating - student.startingRating
                      : null;
                  const uscfProfile = getUscfProfileInfo(student.uscfId);
                  const liveProv = formatProvisionalTag(
                    live?.isProvisional,
                    live?.provisionalGames
                  );
                  const STALE_SYNC_DIFF_MS = 36 * 3_600_000;
                  const uscfSyncFlag = (() => {
                    if (!student.uscfId || student.uscfSyncError) return null;
                    if (!student.uscfSyncedAt) return "unsynced" as const;
                    if (
                      latestUscfSyncedMs !== null &&
                      latestUscfSyncedMs - Date.parse(student.uscfSyncedAt) >
                        STALE_SYNC_DIFF_MS
                    ) {
                      return "stale" as const;
                    }
                    return null;
                  })();

                  const liveTooltipParts: string[] = [];
                  if (uscfProfile) {
                    liveTooltipParts.push(
                      `Open USCF #${uscfProfile.memberId} on ratings.uschess.org`
                    );
                  }
                  if (student.uscfLastEventDate) {
                    liveTooltipParts.push(
                      `Last USCF event: ${formatDateOnly(student.uscfLastEventDate)}`
                    );
                  }
                  if (live) {
                    liveTooltipParts.push(
                      `Last changed: ${formatPacificDateTime(live.recordedAt)}`
                    );
                  }
                  if (student.uscfId) {
                    liveTooltipParts.push(
                      student.uscfSyncedAt
                        ? `Last synced: ${formatPacificDateTime(student.uscfSyncedAt)}`
                        : "Not synced yet"
                    );
                  }
                  if (student.uscfSyncError) {
                    liveTooltipParts.push(
                      `Sync error: ${student.uscfSyncError}`
                    );
                  }

                  return (
                    <tr
                      key={student.id}
                      className={getGenderRowClass(student.gender)}
                    >
                      <td>
                        <Link
                          href={`/students/${student.id}`}
                          className="student-link"
                          title={
                            student.uscfId
                              ? `USCF: ${student.uscfId}`
                              : undefined
                          }
                        >
                          {student.name}
                        </Link>
                      </td>
                      <td className="tabular">
                        {student.startDate ? (
                          formatDateOnly(student.startDate)
                        ) : (
                          <span style={{ color: "var(--ink-muted)" }}>—</span>
                        )}
                      </td>
                      <td
                        className="tabular"
                        title={
                          student.startingRating !== null
                            ? [
                                `Starting USCF: ${student.startingRating}`,
                                live
                                  ? `Total gain: ${
                                      live.rating - student.startingRating > 0
                                        ? `+${live.rating - student.startingRating}`
                                        : live.rating - student.startingRating < 0
                                          ? `−${Math.abs(live.rating - student.startingRating)}`
                                          : "0"
                                    }`
                                  : null,
                              ]
                                .filter(Boolean)
                                .join(" · ")
                            : undefined
                        }
                      >
                        {student.startingRating !== null ? (
                          student.startingRating
                        ) : (
                          <span style={{ color: "var(--ink-muted)" }}>—</span>
                        )}
                      </td>
                      <td
                        className="tabular"
                        title={liveTooltipParts.join(" · ") || undefined}
                      >
                        {live && uscfProfile ? (
                          <a
                            href={uscfProfile.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="rating-profile-link"
                            aria-label={`Open ${student.name}'s USCF profile (${uscfProfile.memberId})`}
                          >
                            <strong>{live.rating}</strong>
                            {liveProv && (
                              <span className="rating-meta-tag">{liveProv}</span>
                            )}
                          </a>
                        ) : live ? (
                          <>
                            <strong>{live.rating}</strong>
                            {liveProv && (
                              <span className="rating-meta-tag">{liveProv}</span>
                            )}
                          </>
                        ) : uscfProfile ? (
                          <a
                            href={uscfProfile.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="rating-profile-link rating-profile-link-muted"
                            aria-label={`Open ${student.name}'s USCF profile (${uscfProfile.memberId})`}
                          >
                            <span>—</span>
                          </a>
                        ) : (
                          <span style={{ color: "var(--ink-muted)" }}>—</span>
                        )}
                        {student.uscfSyncError ? (
                          <span
                            className="rating-sync-err"
                            title={student.uscfSyncError}
                          >
                            {formatShortSyncError(student.uscfSyncError)}
                          </span>
                        ) : (
                          uscfSyncFlag && (
                            <span
                              className="rating-sync-warn"
                              title={
                                student.uscfSyncedAt
                                  ? `USCF last synced: ${formatPacificDateTime(student.uscfSyncedAt)}`
                                  : "USCF has not been synced yet"
                              }
                            >
                              {uscfSyncFlag}
                            </span>
                          )
                        )}
                      </td>
                      <td
                        className="tabular"
                        title={
                          student.uscfLastEventDate
                            ? `Most recent USCF Regular rated event: ${formatDateOnly(student.uscfLastEventDate)}`
                            : undefined
                        }
                      >
                        {student.uscfLastEventDate ? (
                          formatDateOnly(student.uscfLastEventDate)
                        ) : (
                          <span style={{ color: "var(--ink-muted)" }}>—</span>
                        )}
                      </td>
                      <td
                        className="tabular"
                        title={
                          totalChange !== null && live
                            ? `${student.startingRating} → ${live.rating}`
                            : undefined
                        }
                      >
                        {totalChange !== null ? (
                          <DeltaBadge
                            delta={totalChange}
                            comparisonLabel="starting rating"
                          />
                        ) : (
                          <span style={{ color: "var(--ink-muted)" }}>—</span>
                        )}
                      </td>
                      <td>
                        {student.latestStanding ? (
                          (() => {
                            const standingDate =
                              student.latestStanding.datetime.slice(0, 10);
                            const standingMonthShort =
                              formatCompactSupplementMonth(standingDate);
                            const standingMonthFull =
                              formatSupplementMonth(standingDate);
                            return (
                              <>
                                <span
                                  className="badge badge-brass badge-compact tabular"
                                  title={
                                    standingMonthFull ??
                                    formatShortDate(
                                      student.latestStanding.datetime
                                    )
                                  }
                                >
                                  #{student.latestStanding.ranking} ·{" "}
                                  {student.latestStanding.type}
                                </span>
                                {standingMonthShort && (
                                  <span
                                    className="rating-meta-tag"
                                    title={standingMonthFull ?? undefined}
                                  >
                                    {standingMonthShort}
                                  </span>
                                )}
                              </>
                            );
                          })()
                        ) : (
                          <span style={{ color: "var(--ink-muted)" }}>—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table table-compact">
              <thead>
                <tr>
                  <th>
                    <button
                      type="button"
                      className="th-sort-btn"
                      onClick={() => handleSort("name")}
                    >
                      Student{sortIndicator("name")}
                    </button>
                  </th>
                  <th className="text-right">
                    <button
                      type="button"
                      className="th-sort-btn th-sort-btn-right"
                      onClick={() => handleSort("age")}
                    >
                      Age{sortIndicator("age")}
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="th-sort-btn"
                      onClick={() => handleSort("grade")}
                    >
                      Grade{sortIndicator("grade")}
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="th-sort-btn"
                      onClick={() => handleSort("uscfLive")}
                    >
                      USCF Live{sortIndicator("uscfLive")}
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="th-sort-btn"
                      title="USCF Change"
                      onClick={() => handleSort("uscfChange")}
                    >
                      Change{sortIndicator("uscfChange")}
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="th-sort-btn"
                      onClick={() => handleSort("uscfOfficial")}
                    >
                      USCF Official{sortIndicator("uscfOfficial")}
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="th-sort-btn"
                      onClick={() => handleSort("chessCom")}
                    >
                      chess.com{sortIndicator("chessCom")}
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="th-sort-btn"
                      title="chess.com Change"
                      onClick={() => handleSort("chessComChange")}
                    >
                      Change{sortIndicator("chessComChange")}
                    </button>
                  </th>
                  <th>Standing</th>
                  <th>
                    <button
                      type="button"
                      className="th-sort-btn"
                      onClick={() => handleSort("classes")}
                    >
                      Classes{sortIndicator("classes")}
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="th-sort-btn"
                      title="Starting USCF rating when classes began"
                      onClick={() => handleSort("startingRating")}
                    >
                      Start{sortIndicator("startingRating")}
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="th-sort-btn"
                      onClick={() => handleSort("city")}
                    >
                      City{sortIndicator("city")}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {filteredStudents.map((student) => {
                  const age = computeAge(student.birthday);
                  const uscfProfile = getUscfProfileInfo(student.uscfId);
                  const live = student.latestUscfCurrent;
                  const liveProv = formatProvisionalTag(
                    live?.isProvisional,
                    live?.provisionalGames
                  );
                  const official = student.latestUscfOfficial;
                  const officialProv = formatProvisionalTag(
                    official?.isProvisional,
                    official?.provisionalGames
                  );
                  const officialMonthShort = formatCompactSupplementMonth(
                    official?.supplementDate
                  );
                  const officialMonthFull = formatSupplementMonth(
                    official?.supplementDate
                  );
                  const upcoming = student.upcomingUscfOfficial;
                  const upcomingMonth = formatSupplementMonth(
                    upcoming?.supplementDate
                  );
                  const showUpcoming =
                    upcoming !== null &&
                    (!official ||
                      upcoming.rating !== official.rating ||
                      upcoming.supplementDate !== official.supplementDate);
                  const uscfChange = getStudentLatestUscfChange(student);
                  const uscfChangeTooltip = uscfChange
                    ? `${uscfChange.isOfficialFallback ? "USCF Official" : "USCF Live"}: ${uscfChange.rating}${
                        uscfChange.delta !== null
                          ? uscfChange.delta > 0
                            ? ` (+${uscfChange.delta})`
                            : uscfChange.delta < 0
                              ? ` (−${Math.abs(uscfChange.delta)})`
                              : " (0)"
                          : ""
                      } · ${formatPacificDateTime(uscfChange.recordedAt)}`
                    : undefined;

                  const STALE_SYNC_DIFF_MS = 36 * 3_600_000;
                  const uscfSyncFlag = (() => {
                    if (!student.uscfId || student.uscfSyncError) return null;
                    if (!student.uscfSyncedAt) return "unsynced" as const;
                    if (
                      latestUscfSyncedMs !== null &&
                      latestUscfSyncedMs - Date.parse(student.uscfSyncedAt) >
                        STALE_SYNC_DIFF_MS
                    ) {
                      return "stale" as const;
                    }
                    return null;
                  })();
                  const chessComSyncFlag = (() => {
                    if (!student.chessComId || student.chessComSyncError)
                      return null;
                    if (!student.chessComSyncedAt) return "unsynced" as const;
                    if (
                      latestChessComSyncedMs !== null &&
                      latestChessComSyncedMs -
                        Date.parse(student.chessComSyncedAt) >
                        STALE_SYNC_DIFF_MS
                    ) {
                      return "stale" as const;
                    }
                    return null;
                  })();

                  const officialTooltipParts: string[] = [];
                  if (uscfProfile) {
                    officialTooltipParts.push(
                      `Open USCF #${uscfProfile.memberId} on ratings.uschess.org`
                    );
                  }
                  if (officialMonthFull) {
                    officialTooltipParts.push(`Supplement: ${officialMonthFull}`);
                  }
                  if (showUpcoming && upcoming) {
                    officialTooltipParts.push(
                      `Next: ${upcoming.rating}${upcomingMonth ? ` (${upcomingMonth})` : ""}`
                    );
                  }
                  if (official) {
                    officialTooltipParts.push(
                      `Last changed: ${formatPacificDateTime(official.recordedAt)}`
                    );
                  }
                  if (student.uscfId) {
                    officialTooltipParts.push(
                      student.uscfSyncedAt
                        ? `Last synced: ${formatPacificDateTime(student.uscfSyncedAt)}`
                        : "Not synced yet"
                    );
                  }
                  if (student.uscfSyncError) {
                    officialTooltipParts.push(
                      `Sync error: ${student.uscfSyncError}`
                    );
                  }
                  const liveTooltipParts: string[] = [];
                  if (uscfProfile) {
                    liveTooltipParts.push(
                      `Open USCF #${uscfProfile.memberId} on ratings.uschess.org`
                    );
                  }
                  if (live) {
                    liveTooltipParts.push(
                      `Last changed: ${formatPacificDateTime(live.recordedAt)}`
                    );
                  }
                  if (student.uscfId) {
                    liveTooltipParts.push(
                      student.uscfSyncedAt
                        ? `Last synced: ${formatPacificDateTime(student.uscfSyncedAt)}`
                        : "Not synced yet"
                    );
                  }
                  if (student.uscfSyncError) {
                    liveTooltipParts.push(
                      `Sync error: ${student.uscfSyncError}`
                    );
                  }
                  const chessCom = student.latestChessCom;
                  const chessComChange = getStudentLatestChessComChange(student);
                  const chessComChangeTooltip = chessComChange
                    ? `chess.com: ${chessComChange.rating}${
                        chessComChange.delta !== null
                          ? chessComChange.delta > 0
                            ? ` (+${chessComChange.delta})`
                            : chessComChange.delta < 0
                              ? ` (−${Math.abs(chessComChange.delta)})`
                              : " (0)"
                          : ""
                      } · ${formatPacificDateTime(chessComChange.recordedAt)}`
                    : undefined;
                  const chessComHandle =
                    student.chessComId?.trim().replace(/^@/, "") || null;
                  const chessComUrl = chessComHandle
                    ? `https://www.chess.com/member/${encodeURIComponent(chessComHandle)}`
                    : null;
                  const chessComTooltipParts: string[] = [];
                  if (chessComHandle) {
                    chessComTooltipParts.push(
                      `Open ${chessComHandle} on chess.com`
                    );
                  }
                  if (chessCom) {
                    chessComTooltipParts.push(
                      `Last changed: ${formatPacificDateTime(chessCom.recordedAt)}`
                    );
                  }
                  if (student.chessComId) {
                    chessComTooltipParts.push(
                      student.chessComSyncedAt
                        ? `Last synced: ${formatPacificDateTime(student.chessComSyncedAt)}`
                        : "Not synced yet"
                    );
                  }
                  if (student.chessComSyncError) {
                    chessComTooltipParts.push(
                      `Sync error: ${student.chessComSyncError}`
                    );
                  }

                  const studentTooltipParts: string[] = [];
                  if (student.uscfId) studentTooltipParts.push(`USCF: ${student.uscfId}`);
                  if (student.chessComId) {
                    studentTooltipParts.push(`chess.com: ${student.chessComId}`);
                  }
                  if (student.startDate) {
                    studentTooltipParts.push(`Since ${student.startDate}`);
                  }

                  return (
                    <tr
                      key={student.id}
                      className={getGenderRowClass(student.gender)}
                    >
                      <td>
                        <Link
                          href={`/students/${student.id}`}
                          className="student-link"
                          title={studentTooltipParts.join(" · ") || undefined}
                        >
                          {student.name}
                        </Link>
                      </td>
                      <td
                        className="text-right tabular"
                        title={
                          student.birthday
                            ? `Birthday: ${student.birthday}`
                            : undefined
                        }
                      >
                        {age !== null ? (
                          age
                        ) : (
                          <span style={{ color: "var(--ink-muted)" }}>—</span>
                        )}
                      </td>
                      <td>
                        {student.grade ? (
                          student.grade
                        ) : (
                          <span style={{ color: "var(--ink-muted)" }}>—</span>
                        )}
                      </td>
                      <td
                        className="tabular"
                        title={liveTooltipParts.join(" · ") || undefined}
                      >
                        {live && uscfProfile ? (
                          <a
                            href={uscfProfile.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="rating-profile-link"
                            aria-label={`Open ${student.name}'s USCF profile (${uscfProfile.memberId})`}
                          >
                            <strong>{live.rating}</strong>
                            {liveProv && (
                              <span className="rating-meta-tag">{liveProv}</span>
                            )}
                          </a>
                        ) : live ? (
                          <>
                            <strong>{live.rating}</strong>
                            {liveProv && (
                              <span className="rating-meta-tag">{liveProv}</span>
                            )}
                          </>
                        ) : uscfProfile ? (
                          <a
                            href={uscfProfile.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="rating-profile-link rating-profile-link-muted"
                            aria-label={`Open ${student.name}'s USCF profile (${uscfProfile.memberId})`}
                          >
                            <span>—</span>
                          </a>
                        ) : (
                          <span style={{ color: "var(--ink-muted)" }}>—</span>
                        )}
                        {student.uscfSyncError ? (
                          <span
                            className="rating-sync-err"
                            title={student.uscfSyncError}
                          >
                            {formatShortSyncError(student.uscfSyncError)}
                          </span>
                        ) : (
                          uscfSyncFlag && (
                            <span
                              className="rating-sync-warn"
                              title={
                                student.uscfSyncedAt
                                  ? `USCF last synced: ${formatPacificDateTime(student.uscfSyncedAt)}`
                                  : "USCF has not been synced yet"
                              }
                            >
                              {uscfSyncFlag}
                            </span>
                          )
                        )}
                      </td>
                      <td className="tabular" title={uscfChangeTooltip}>
                        {uscfChange ? (
                          <>
                            {uscfChange.isOfficialFallback && (
                              <span className="rating-meta-tag">Official</span>
                            )}
                            <DeltaBadge delta={uscfChange.delta} />
                            <RatingAgeTag
                              recordedAt={uscfChange.recordedAt}
                              nowMs={nowMs}
                            />
                          </>
                        ) : (
                          <span style={{ color: "var(--ink-muted)" }}>—</span>
                        )}
                      </td>
                      <td
                        className="tabular"
                        title={officialTooltipParts.join(" · ") || undefined}
                      >
                        {official && uscfProfile ? (
                          <>
                            <a
                              href={uscfProfile.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="rating-profile-link"
                              aria-label={`Open ${student.name}'s USCF profile (${uscfProfile.memberId})`}
                            >
                              <strong>{official.rating}</strong>
                              {officialProv && (
                                <span className="rating-meta-tag">
                                  {officialProv}
                                </span>
                              )}
                              <DeltaBadge delta={official.delta} />
                            </a>
                            {officialMonthShort && (
                              <span className="rating-meta-tag">
                                {officialMonthShort}
                              </span>
                            )}
                            {!officialMonthShort && (
                              <RatingAgeTag
                                recordedAt={official.recordedAt}
                                nowMs={nowMs}
                                label="Recorded"
                              />
                            )}
                          </>
                        ) : official ? (
                          <>
                            <strong>{official.rating}</strong>
                            {officialProv && (
                              <span className="rating-meta-tag">
                                {officialProv}
                              </span>
                            )}
                            {officialMonthShort && (
                              <span className="rating-meta-tag">
                                {officialMonthShort}
                              </span>
                            )}
                            <DeltaBadge delta={official.delta} />
                            {!officialMonthShort && (
                              <RatingAgeTag
                                recordedAt={official.recordedAt}
                                nowMs={nowMs}
                                label="Recorded"
                              />
                            )}
                          </>
                        ) : uscfProfile ? (
                          <a
                            href={uscfProfile.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="rating-profile-link rating-profile-link-muted"
                            aria-label={`Open ${student.name}'s USCF profile (${uscfProfile.memberId})`}
                          >
                            <span>—</span>
                          </a>
                        ) : (
                          <span style={{ color: "var(--ink-muted)" }}>—</span>
                        )}
                      </td>
                      <td
                        className="tabular"
                        title={chessComTooltipParts.join(" · ") || undefined}
                      >
                        {chessCom && chessComUrl ? (
                          <a
                            href={chessComUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="rating-profile-link"
                            aria-label={`Open ${student.name}'s chess.com profile (${chessComHandle})`}
                          >
                            <strong>{chessCom.rating}</strong>
                          </a>
                        ) : chessCom ? (
                          <strong>{chessCom.rating}</strong>
                        ) : chessComUrl ? (
                          <a
                            href={chessComUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="rating-profile-link rating-profile-link-muted"
                            aria-label={`Open ${student.name}'s chess.com profile (${chessComHandle})`}
                          >
                            <span>—</span>
                          </a>
                        ) : (
                          <span style={{ color: "var(--ink-muted)" }}>—</span>
                        )}
                        {student.chessComSyncError ? (
                          <span
                            className="rating-sync-err"
                            title={student.chessComSyncError}
                          >
                            {formatShortSyncError(student.chessComSyncError)}
                          </span>
                        ) : (
                          chessComSyncFlag && (
                            <span
                              className="rating-sync-warn"
                              title={
                                student.chessComSyncedAt
                                  ? `chess.com last synced: ${formatPacificDateTime(student.chessComSyncedAt)}`
                                  : "chess.com has not been synced yet"
                              }
                            >
                              {chessComSyncFlag}
                            </span>
                          )
                        )}
                      </td>
                      <td className="tabular" title={chessComChangeTooltip}>
                        {chessComChange ? (
                          <>
                            <DeltaBadge delta={chessComChange.delta} />
                            <RatingAgeTag
                              recordedAt={chessComChange.recordedAt}
                              nowMs={nowMs}
                            />
                          </>
                        ) : (
                          <span style={{ color: "var(--ink-muted)" }}>—</span>
                        )}
                      </td>
                      <td>
                        {student.latestStanding ? (
                          (() => {
                            const standingDate =
                              student.latestStanding.datetime.slice(0, 10);
                            const standingMonthShort =
                              formatCompactSupplementMonth(standingDate);
                            const standingMonthFull =
                              formatSupplementMonth(standingDate);
                            return (
                              <>
                                <span
                                  className="badge badge-brass badge-compact tabular"
                                  title={
                                    standingMonthFull ??
                                    formatShortDate(
                                      student.latestStanding.datetime
                                    )
                                  }
                                >
                                  #{student.latestStanding.ranking} ·{" "}
                                  {student.latestStanding.type}
                                </span>
                                {standingMonthShort && (
                                  <span
                                    className="rating-meta-tag"
                                    title={standingMonthFull ?? undefined}
                                  >
                                    {standingMonthShort}
                                  </span>
                                )}
                              </>
                            );
                          })()
                        ) : (
                          <span style={{ color: "var(--ink-muted)" }}>—</span>
                        )}
                      </td>
                      <td className="classes-cell">
                        {(() => {
                          const todayIso = getCurrentPacificTime(
                            new Date(renderedAt)
                          ).date;
                          const todayYear = todayIso.slice(0, 4);
                          const sortedBaseClasses = [...student.baseClasses].sort(
                            (a, b) => a.name.localeCompare(b.name)
                          );
                          return (
                            <div className="classes-cell-stack">
                              <div className="chips">
                                {sortedBaseClasses.length > 0 ? (
                                  sortedBaseClasses.map((cls) => {
                                    const filterVal = String(cls.id);
                                    const isSelected =
                                      classFilter === filterVal;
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
                                    const isOverridden =
                                      Boolean(activeReplacement);
                                    const tooltip = isSelected
                                      ? `Clear ${cls.name} filter`
                                      : activeReplacement
                                        ? activeReplacement.kind === "switch"
                                          ? `Regular class — switched to ${
                                              activeReplacement.className ??
                                              "another class"
                                            } until ${formatDateOnly(
                                              activeReplacement.endDate
                                            )}`
                                          : `Regular class — paused until ${formatDateOnly(
                                              activeReplacement.endDate
                                            )}`
                                        : `Filter by ${cls.name}`;
                                    return (
                                      <button
                                        key={cls.id}
                                        type="button"
                                        className={`badge ${
                                          isOverridden
                                            ? "badge-neutral class-chip-overridden"
                                            : "badge-green"
                                        } badge-compact class-chip-btn${
                                          isSelected
                                            ? " class-chip-btn-active"
                                            : ""
                                        }`}
                                        aria-pressed={isSelected}
                                        title={tooltip}
                                        onClick={() =>
                                          toggleClassFilter(filterVal)
                                        }
                                      >
                                        {cls.name}
                                      </button>
                                    );
                                  })
                                ) : student.enrollmentOverrides.length === 0 ? (
                                  <button
                                    type="button"
                                    className={`badge badge-neutral badge-compact class-chip-btn${
                                      classFilter === "unassigned"
                                        ? " class-chip-btn-active"
                                        : ""
                                    }`}
                                    aria-pressed={classFilter === "unassigned"}
                                    title={
                                      classFilter === "unassigned"
                                        ? "Clear unassigned filter"
                                        : "Filter students with no class"
                                    }
                                    onClick={() =>
                                      toggleClassFilter("unassigned")
                                    }
                                  >
                                    No class
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className={`badge badge-neutral badge-compact class-chip-btn${
                                      classFilter === "unassigned"
                                        ? " class-chip-btn-active"
                                        : ""
                                    }`}
                                    aria-pressed={classFilter === "unassigned"}
                                    title={
                                      classFilter === "unassigned"
                                        ? "Clear unassigned filter"
                                        : "No regular class — click to filter unassigned students"
                                    }
                                    onClick={() =>
                                      toggleClassFilter("unassigned")
                                    }
                                  >
                                    No regular class
                                  </button>
                                )}
                              </div>
                              {student.enrollmentOverrides.length > 0 && (
                                <div className="chips">
                                  {student.enrollmentOverrides.map((ov) => {
                                    const status = getEnrollmentOverrideStatus(
                                      ov,
                                      todayIso
                                    );
                                    const isActiveOv = status === "active";
                                    const prefix = isActiveOv ? "Now: " : "";
                                    const range = formatCompactOverrideRange(
                                      ov.startDate,
                                      ov.endDate,
                                      todayYear
                                    );
                                    const label =
                                      ov.kind === "switch"
                                        ? `${prefix}${
                                            ov.replacesClassName ?? "Class"
                                          } → ${
                                            ov.className ?? "Class"
                                          } (${range})`
                                        : ov.kind === "add"
                                          ? `${prefix}+ ${
                                              ov.className ?? "Class"
                                            } (${range})`
                                          : `${prefix}Pause ${
                                              ov.replacesClassName ?? "Class"
                                            } (${range})`;
                                    const fullStatus = isActiveOv
                                      ? "Active exception"
                                      : "Upcoming exception";
                                    const fullDates =
                                      ov.startDate === ov.endDate
                                        ? formatDateOnly(ov.startDate)
                                        : `${formatDateOnly(
                                            ov.startDate
                                          )} – ${formatDateOnly(ov.endDate)}`;
                                    const tooltip = [
                                      `${fullStatus}: ${fullDates}`,
                                      ov.note ? `Note: ${ov.note}` : null,
                                      "Click to view or edit exceptions",
                                    ]
                                      .filter(Boolean)
                                      .join(" · ");
                                    if (ov.kind === "pause") {
                                      return (
                                        <Link
                                          key={ov.id}
                                          href={`/students/${student.id}#scheduled-changes`}
                                          className="override-pause-link tabular"
                                          title={tooltip}
                                        >
                                          Paused{" "}
                                          {ov.replacesClassName ?? "Class"} (
                                          {range})
                                        </Link>
                                      );
                                    }
                                    return (
                                      <Link
                                        key={ov.id}
                                        href={`/students/${student.id}#scheduled-changes`}
                                        className={`badge badge-compact override-chip-link ${
                                          isActiveOv
                                            ? "badge-brass"
                                            : "badge-info"
                                        }`}
                                        title={tooltip}
                                      >
                                        {label}
                                      </Link>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          );
                        })()}
                      </td>
                      <td
                        className="tabular"
                        title={(() => {
                          if (student.startingRating === null) return undefined;
                          const currentRef = live ?? official;
                          const parts = [
                            `Starting USCF: ${student.startingRating}`,
                          ];
                          if (currentRef) {
                            const totalGain =
                              currentRef.rating - student.startingRating;
                            parts.push(
                              `Total gain: ${
                                totalGain > 0
                                  ? `+${totalGain}`
                                  : totalGain < 0
                                    ? `−${Math.abs(totalGain)}`
                                    : "0"
                              }`
                            );
                          }
                          return parts.join(" · ");
                        })()}
                      >
                        {student.startingRating !== null ? (
                          student.startingRating
                        ) : (
                          <span style={{ color: "var(--ink-muted)" }}>—</span>
                        )}
                      </td>
                      <td>
                        {student.city ? (
                          student.city
                        ) : (
                          <span style={{ color: "var(--ink-muted)" }}>—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {modalOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="student-modal-title"
        >
          <div className="modal-panel">
            <div className="modal-header">
              <h2 id="student-modal-title" className="modal-title">
                Add Student
              </h2>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setModalOpen(false)}
              >
                Close
              </button>
            </div>
            <div className="modal-body">
              {error && (
                <div className="banner banner-err" role="alert">
                  <span>{error}</span>
                </div>
              )}
              <form onSubmit={handleSubmit}>
                <div className="form-grid-2">
                  <div className="form-field">
                    <label htmlFor="s-name" className="form-label">
                      Student Name *
                    </label>
                    <input
                      id="s-name"
                      type="text"
                      className="input"
                      required
                      value={form.name}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, name: e.target.value }))
                      }
                      placeholder="e.g. Maya Chen"
                    />
                  </div>

                  <div className="form-field">
                    <label htmlFor="s-gender" className="form-label">
                      Gender
                    </label>
                    <select
                      id="s-gender"
                      className="select"
                      value={form.gender}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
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
                    <label htmlFor="s-status" className="form-label">
                      Status
                    </label>
                    <select
                      id="s-status"
                      className="select"
                      value={form.isActive ? "active" : "inactive"}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          isActive: e.target.value === "active",
                        }))
                      }
                    >
                      <option value="active">Active</option>
                      <option value="inactive">Inactive</option>
                    </select>
                  </div>

                  <div className="form-field">
                    <label htmlFor="s-uscf" className="form-label">
                      USCF ID
                    </label>
                    <input
                      id="s-uscf"
                      type="text"
                      className="input mono"
                      value={form.uscfId}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, uscfId: e.target.value }))
                      }
                      placeholder="e.g. 30412345"
                    />
                  </div>

                  {form.isActive ? (
                    <div className="form-field">
                      <label htmlFor="s-chesscom" className="form-label">
                        chess.com ID
                      </label>
                      <input
                        id="s-chesscom"
                        type="text"
                        className="input mono"
                        value={form.chessComId}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            chessComId: e.target.value,
                          }))
                        }
                        placeholder="e.g. maya_chess"
                      />
                    </div>
                  ) : (
                    <div className="form-field form-field-full">
                      <p className="form-hint">
                        Inactive students are unenrolled from classes and only
                        track current USCF rating and USCF standings.
                      </p>
                    </div>
                  )}

                  <div className="form-field">
                    <label htmlFor="s-start" className="form-label">
                      Start Date
                    </label>
                    <input
                      id="s-start"
                      type="date"
                      className="input tabular"
                      value={form.startDate}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          startDate: e.target.value,
                        }))
                      }
                    />
                  </div>

                  <div className="form-field">
                    <label htmlFor="s-starting-rating" className="form-label">
                      Starting USCF Rating
                    </label>
                    <input
                      id="s-starting-rating"
                      type="number"
                      min={100}
                      max={3500}
                      step={1}
                      className="input tabular"
                      value={form.startingRating}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          startingRating: e.target.value,
                        }))
                      }
                      placeholder="e.g. 850"
                    />
                  </div>

                  <div className="form-field">
                    <label htmlFor="s-bday" className="form-label">
                      Birthday
                    </label>
                    <input
                      id="s-bday"
                      type="date"
                      className="input tabular"
                      value={form.birthday}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          birthday: e.target.value,
                        }))
                      }
                    />
                  </div>

                  <div className="form-field">
                    <label htmlFor="s-grade" className="form-label">
                      Grade
                    </label>
                    <input
                      id="s-grade"
                      type="text"
                      className="input"
                      list="student-grade-suggestions"
                      value={form.grade}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          grade: e.target.value,
                        }))
                      }
                      placeholder="e.g. K, 3, 8"
                    />
                    <datalist id="student-grade-suggestions">
                      {STUDENT_GRADE_SUGGESTIONS.map((g) => (
                        <option key={g} value={g} />
                      ))}
                    </datalist>
                  </div>

                  <div className="form-field">
                    <label htmlFor="s-city" className="form-label">
                      City
                    </label>
                    <CityField
                      id="s-city"
                      value={form.city}
                      onChange={(city) =>
                        setForm((prev) => ({
                          ...prev,
                          city,
                        }))
                      }
                      existingCities={existingCities}
                      placeholder="e.g. Cupertino"
                    />
                  </div>

                  {form.isActive && (
                    <div className="form-field form-field-full">
                      <span className="form-label">Enrolled Classes</span>
                      {classes.length === 0 ? (
                        <p className="form-hint">
                          No classes created yet. You can{" "}
                          <Link
                            href="/calendar#all-classes"
                            style={{ color: "var(--accent)", textDecoration: "underline" }}
                            onClick={() => setModalOpen(false)}
                          >
                            add classes
                          </Link>{" "}
                          later and assign this student.
                        </p>
                      ) : (
                        <div className="checkbox-grid">
                          {classes.map((cls) => {
                            const checked = form.classIds.includes(cls.id);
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
                    onClick={() => setModalOpen(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={saving}
                  >
                    {saving ? "Saving…" : "Create Student"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
