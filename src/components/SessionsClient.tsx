"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import DbBanner from "@/components/DbBanner";
import {
  formatShortYearMonthLabel,
  formatYearMonthLabel,
  getEffectiveSessionRate,
  getTieredSessionRate,
  shiftYearMonthKey,
  toYearMonthKey,
} from "@/lib/billing";
import { resolveClassRosterOnDate } from "@/lib/enrollments";
import {
  formatClassSchedulesSummary,
  formatCurrency,
  formatDateTime,
} from "@/lib/format";
import {
  getTodayPacificDate,
  isValidIsoDate,
  isoToPacificDateTimeInput,
  pacificLocalInputToIso,
} from "@/lib/pacific-time";
import {
  ALLOWED_DURATIONS,
  snapToAllowedDuration,
  type AllowedDuration,
  type ClassDto,
  type DatabaseStatus,
  type EnrollmentOverrideDto,
  type SessionDto,
} from "@/lib/types";

interface StudentOption {
  id: number;
  name: string;
  isActive: boolean;
  classIds: number[];
}

interface Props {
  dbStatus: DatabaseStatus;
  initialSessions: SessionDto[];
  classes: ClassDto[];
  students: StudentOption[];
  enrollmentOverrides: EnrollmentOverrideDto[];
  currentMonth: string;
  initialViewMode?: "month" | "all";
  initialSelectedMonth?: string;
}

export default function SessionsClient({
  dbStatus,
  initialSessions,
  classes,
  students,
  enrollmentOverrides,
  currentMonth,
  initialViewMode = "month",
  initialSelectedMonth,
}: Props) {
  const router = useRouter();
  const dbReady = dbStatus.status === "connected";

  const [editingSession, setEditingSession] = useState<SessionDto | null>(null);
  const [classId, setClassId] = useState<string>("");
  const [title, setTitle] = useState<string>("");
  const [dateTime, setDateTime] = useState("");
  const [duration, setDuration] = useState<AllowedDuration>(60);
  const [selectedStudentIds, setSelectedStudentIds] = useState<number[]>([]);
  const [priceOverride, setPriceOverride] = useState("");

  const [filterClassId, setFilterClassId] = useState("all");
  const [filterStudentId, setFilterStudentId] = useState("all");
  const [viewMode, setViewMode] = useState<"month" | "all">(initialViewMode);
  const [selectedMonth, setSelectedMonth] = useState<string>(
    initialSelectedMonth ?? currentMonth
  );
  const monthRailRef = useRef<HTMLDivElement | null>(null);
  const hasScrolledRailRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);

  const selectedClass = classes.find((c) => String(c.id) === classId) ?? null;

  const trimmedOverride = priceOverride.trim();
  const parsedOverride =
    trimmedOverride === "" ? null : Number(trimmedOverride);
  const validOverride =
    parsedOverride !== null &&
    Number.isFinite(parsedOverride) &&
    parsedOverride >= 0
      ? parsedOverride
      : null;
  const autoRate = getTieredSessionRate(selectedStudentIds.length, duration);
  const previewRate = getEffectiveSessionRate(
    selectedStudentIds.length,
    validOverride,
    duration
  );

  const sessionsWithMonth = useMemo(
    () =>
      initialSessions.map((session) => ({
        session,
        monthKey: toYearMonthKey(session.datetime),
      })),
    [initialSessions]
  );

  const maxMonth = useMemo(() => {
    let max = currentMonth;
    for (const item of sessionsWithMonth) {
      if (item.monthKey > max) max = item.monthKey;
    }
    return max;
  }, [sessionsWithMonth, currentMonth]);

  const attributeFilteredSessions = useMemo(() => {
    return sessionsWithMonth.filter(({ session: s }) => {
      if (filterClassId !== "all" && s.classId !== Number(filterClassId)) {
        return false;
      }
      if (
        filterStudentId !== "all" &&
        !s.studentIds.includes(Number(filterStudentId))
      ) {
        return false;
      }
      return true;
    });
  }, [sessionsWithMonth, filterClassId, filterStudentId]);

  const {
    monthPills,
    visibleSessions,
    earlierMonthWithSessions,
    laterMonthWithSessions,
    visibleTotalBilled,
  } = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of attributeFilteredSessions) {
      counts.set(item.monthKey, (counts.get(item.monthKey) ?? 0) + 1);
    }

    const pillKeys = new Set<string>(counts.keys());
    pillKeys.add(currentMonth);
    if (viewMode === "month") {
      pillKeys.add(selectedMonth);
    }

    const pills = Array.from(pillKeys)
      .sort((a, b) => a.localeCompare(b))
      .map((monthKey) => ({
        monthKey,
        count: counts.get(monthKey) ?? 0,
      }));

    const visible =
      viewMode === "all"
        ? attributeFilteredSessions.map((item) => item.session)
        : attributeFilteredSessions
            .filter((item) => item.monthKey === selectedMonth)
            .map((item) => item.session);

    let earlier: string | null = null;
    let later: string | null = null;
    for (const [key, count] of counts.entries()) {
      if (count <= 0) continue;
      if (key < selectedMonth && (earlier === null || key > earlier)) {
        earlier = key;
      }
      if (key > selectedMonth && (later === null || key < later)) {
        later = key;
      }
    }

    let billedCents = 0;
    for (const s of visible) {
      billedCents +=
        Math.round(s.effectiveRatePerStudent * 100) * s.students.length;
    }

    return {
      monthPills: pills,
      visibleSessions: visible,
      earlierMonthWithSessions: earlier,
      laterMonthWithSessions: later,
      visibleTotalBilled: billedCents / 100,
    };
  }, [attributeFilteredSessions, currentMonth, selectedMonth, viewMode]);

  function syncUrlMonth(nextMode: "month" | "all", nextMonth: string) {
    const nextUrl =
      nextMode === "all"
        ? "/sessions?month=all"
        : nextMonth !== currentMonth
          ? `/sessions?month=${nextMonth}`
          : "/sessions";
    window.history.replaceState(null, "", nextUrl);
  }

  function selectMonth(monthKey: string) {
    setSelectedMonth(monthKey);
    setViewMode("month");
    syncUrlMonth("month", monthKey);
  }

  function selectAll() {
    setViewMode("all");
    syncUrlMonth("all", selectedMonth);
  }

  function toggleViewAll() {
    if (viewMode === "all") {
      selectMonth(selectedMonth);
    } else {
      selectAll();
    }
  }

  function handlePrevMonth() {
    if (viewMode === "all") {
      selectMonth(shiftYearMonthKey(currentMonth, -1));
    } else {
      selectMonth(shiftYearMonthKey(selectedMonth, -1));
    }
  }

  function handleNextMonth() {
    if (viewMode === "all") {
      selectMonth(currentMonth);
    } else if (selectedMonth < maxMonth) {
      selectMonth(shiftYearMonthKey(selectedMonth, 1));
    }
  }

  useEffect(() => {
    if (viewMode !== "month") return;
    const rail = monthRailRef.current;
    if (!rail) return;
    const activePill = rail.querySelector<HTMLElement>(
      `[data-month-key="${selectedMonth}"]`
    );
    if (!activePill) return;
    const railRect = rail.getBoundingClientRect();
    const pillRect = activePill.getBoundingClientRect();
    const padding = 12;
    let delta = 0;
    if (pillRect.left < railRect.left + padding) {
      delta = pillRect.left - (railRect.left + padding);
    } else if (pillRect.right > railRect.right - padding) {
      delta = pillRect.right - (railRect.right - padding);
    }
    if (delta !== 0) {
      rail.scrollBy({
        left: delta,
        behavior: hasScrolledRailRef.current ? "smooth" : "auto",
      });
    }
    hasScrolledRailRef.current = true;
  }, [selectedMonth, viewMode, monthPills.length]);

  useEffect(() => {
    if (!editingSession) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setEditingSession(null);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editingSession]);

  function toggleStudent(studentId: number) {
    setSelectedStudentIds((prev) =>
      prev.includes(studentId)
        ? prev.filter((id) => id !== studentId)
        : [...prev, studentId]
    );
  }

  const sessionStudentIdsSet = useMemo(() => {
    const ids = new Set<number>();
    for (const s of initialSessions) {
      for (const sid of s.studentIds) {
        ids.add(sid);
      }
    }
    return ids;
  }, [initialSessions]);

  const filterableStudents = useMemo(
    () =>
      students.filter((st) => st.isActive || sessionStudentIdsSet.has(st.id)),
    [students, sessionStudentIdsSet]
  );

  function selectEnrolledForClass() {
    const numericId = Number(classId);
    if (!numericId) return;
    const rawDate = dateTime.slice(0, 10);
    const sessionDate = isValidIsoDate(rawDate)
      ? rawDate
      : getTodayPacificDate();
    const activeStudents = students.filter((s) => s.isActive);
    const baseClassIdsByStudent = new Map<number, number[]>();
    for (const s of activeStudents) {
      baseClassIdsByStudent.set(s.id, s.classIds);
    }
    const overridesByStudent = new Map<number, EnrollmentOverrideDto[]>();
    for (const ov of enrollmentOverrides) {
      const list = overridesByStudent.get(ov.studentId) ?? [];
      list.push(ov);
      overridesByStudent.set(ov.studentId, list);
    }
    const roster = resolveClassRosterOnDate(
      numericId,
      sessionDate,
      activeStudents,
      baseClassIdsByStudent,
      overridesByStudent
    );
    setSelectedStudentIds(roster.scheduledStudents.map((s) => s.id));
  }

  function startEdit(session: SessionDto) {
    setError(null);
    setModalError(null);
    setEditingSession(session);
    setClassId(session.classId !== null ? String(session.classId) : "");
    setTitle(session.title ?? session.className ?? "");
    setDateTime(isoToPacificDateTimeInput(session.datetime));
    setDuration(snapToAllowedDuration(session.effectiveDuration));
    setSelectedStudentIds([...session.studentIds]);
    setPriceOverride(
      session.pricePerStudentOverride !== null
        ? session.pricePerStudentOverride.toFixed(2)
        : ""
    );
  }

  function closeModal() {
    setModalError(null);
    setEditingSession(null);
  }

  async function handleSubmitEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingSession) return;
    setModalError(null);

    if (
      trimmedOverride !== "" &&
      (!Number.isFinite(Number(trimmedOverride)) || Number(trimmedOverride) < 0)
    ) {
      setModalError(
        "Rate override must be 0 or greater, or left blank for auto pricing."
      );
      return;
    }

    if (!dateTime.trim()) {
      setModalError("Date and time are required.");
      return;
    }

    setSaving(true);
    try {
      const nextClassId = classId ? Number(classId) : null;
      const nextSelectedClass =
        nextClassId !== null
          ? (classes.find((c) => c.id === nextClassId) ?? null)
          : null;
      const payload: {
        classId: number | null;
        className?: string | null;
        title: string | null;
        studentIds: number[];
        datetime: string;
        duration: AllowedDuration;
        pricePerStudent: number | null;
      } = {
        classId: nextClassId,
        title: title.trim() || nextSelectedClass?.name || null,
        studentIds: selectedStudentIds,
        datetime: pacificLocalInputToIso(dateTime),
        duration,
        pricePerStudent:
          trimmedOverride === "" ? null : Number(trimmedOverride),
      };
      if (nextSelectedClass) {
        payload.className = nextSelectedClass.name;
      } else if (editingSession.classId !== null && nextClassId === null) {
        payload.className = null;
      }
      const res = await fetch(`/api/sessions/${editingSession.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setModalError(data.error ?? "Failed to save session.");
        return;
      }
      closeModal();
      router.refresh();
    } catch {
      setModalError("Network error while saving session.");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(session: SessionDto) {
    const confirmed = window.confirm(
      `Delete this session from ${formatDateTime(session.datetime)}?`
    );
    if (!confirmed) return;

    setDeletingId(session.id);
    setError(null);
    try {
      const res = await fetch(`/api/sessions/${session.id}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to delete session.");
        return;
      }
      if (editingSession?.id === session.id) closeModal();
      router.refresh();
    } catch {
      setError("Network error while deleting session.");
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="section-stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="page-title">Sessions</h1>
          <p className="page-subtitle">
            Review logged coaching sessions by month, edit attendance or rates,
            or remove entries. Log new sessions from the Calendar.
          </p>
        </div>
        <Link href="/calendar" className="btn btn-primary btn-sm">
          Log on Calendar →
        </Link>
      </div>

      <DbBanner dbStatus={dbStatus} />

      {error && (
        <div
          className="banner banner-err"
          role="alert"
          style={{ marginBottom: 0 }}
        >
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

      <div className="toolbar" style={{ marginBottom: 0 }}>
        <div style={{ minWidth: 200 }}>
          <label htmlFor="filter-sess-class" className="sr-only">
            Filter by class
          </label>
          <select
            id="filter-sess-class"
            className="select"
            value={filterClassId}
            onChange={(e) => setFilterClassId(e.target.value)}
          >
            <option value="all">All classes</option>
            {classes.map((cls) => (
              <option key={cls.id} value={String(cls.id)}>
                {cls.name}
              </option>
            ))}
          </select>
        </div>
        <div style={{ minWidth: 200 }}>
          <label htmlFor="filter-sess-student" className="sr-only">
            Filter by student
          </label>
          <select
            id="filter-sess-student"
            className="select"
            value={filterStudentId}
            onChange={(e) => setFilterStudentId(e.target.value)}
          >
            <option value="all">All students</option>
            {filterableStudents.map((st) => (
              <option key={st.id} value={String(st.id)}>
                {st.name}
                {!st.isActive ? " (inactive)" : ""}
              </option>
            ))}
          </select>
        </div>

        <div className="month-controls sessions-month-controls">
          <div className="month-switcher">
            <button
              type="button"
              className="month-switcher-btn"
              aria-label="Previous month"
              title="Previous month"
              onClick={handlePrevMonth}
            >
              ‹
            </button>
            <button
              type="button"
              className={`month-switcher-label sessions-month-label tabular${
                viewMode === "month" ? " month-switcher-label-active" : ""
              }`}
              aria-pressed={viewMode === "month"}
              onClick={() => selectMonth(selectedMonth)}
            >
              {formatYearMonthLabel(selectedMonth)}
            </button>
            <button
              type="button"
              className="month-switcher-btn"
              aria-label="Next month"
              title="Next month"
              disabled={viewMode === "month" && selectedMonth >= maxMonth}
              onClick={handleNextMonth}
            >
              ›
            </button>
          </div>
          {viewMode === "month" && selectedMonth !== currentMonth && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => selectMonth(currentMonth)}
            >
              This Month
            </button>
          )}
          <button
            type="button"
            className={`filter-pill sessions-view-all-pill${
              viewMode === "all" ? " filter-pill-active" : ""
            }`}
            aria-pressed={viewMode === "all"}
            onClick={toggleViewAll}
          >
            <span>View All</span>
            <span className="filter-pill-count tabular">
              {attributeFilteredSessions.length}
            </span>
          </button>
        </div>
      </div>

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">
            {viewMode === "all"
              ? "All Sessions"
              : formatYearMonthLabel(selectedMonth)}
          </h2>
          <span className="card-subtitle tabular">
            {visibleSessions.length} session
            {visibleSessions.length === 1 ? "" : "s"}
            {viewMode === "month" &&
            attributeFilteredSessions.length > 0 &&
            attributeFilteredSessions.length !== visibleSessions.length
              ? ` · ${attributeFilteredSessions.length} total`
              : ""}
            {visibleTotalBilled > 0
              ? ` · ${formatCurrency(visibleTotalBilled)}`
              : ""}
          </span>
        </div>
        {initialSessions.length > 0 && monthPills.length > 1 && (
          <div
            className="sessions-month-strip"
            role="navigation"
            aria-label="Browse sessions by month"
          >
            <div className="sessions-month-rail" ref={monthRailRef}>
              {monthPills.map((m) => {
                const isActive =
                  viewMode === "month" && selectedMonth === m.monthKey;
                return (
                  <button
                    key={m.monthKey}
                    type="button"
                    data-month-key={m.monthKey}
                    className={`filter-pill sessions-month-pill${
                      isActive ? " filter-pill-active" : ""
                    }${m.count === 0 ? " sessions-month-pill-empty" : ""}`}
                    aria-pressed={isActive}
                    onClick={() => selectMonth(m.monthKey)}
                  >
                    <span>{formatShortYearMonthLabel(m.monthKey)}</span>
                    <span className="filter-pill-count tabular">{m.count}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {visibleSessions.length === 0 ? (
          initialSessions.length === 0 ? (
            <div className="empty-state">
              <div className="empty-state-title">No sessions logged</div>
              <p className="empty-state-desc">
                Log completed sessions directly from the Weekly Calendar.
              </p>
              <Link href="/calendar" className="btn btn-primary btn-sm">
                Go to Calendar →
              </Link>
            </div>
          ) : attributeFilteredSessions.length === 0 ? (
            <div className="empty-state">
              <div className="empty-state-title">No matching sessions</div>
              <p className="empty-state-desc">
                No sessions match the current class and student filters.
              </p>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setFilterClassId("all");
                  setFilterStudentId("all");
                }}
              >
                Clear filters
              </button>
            </div>
          ) : (
            <div className="empty-state">
              <div className="empty-state-title">
                No sessions in {formatYearMonthLabel(selectedMonth)}
              </div>
              <p className="empty-state-desc">
                Switch to another month or view all logged sessions.
              </p>
              <div
                style={{
                  display: "flex",
                  justifyContent: "center",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                {earlierMonthWithSessions ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => selectMonth(earlierMonthWithSessions)}
                  >
                    Jump to{" "}
                    {formatShortYearMonthLabel(earlierMonthWithSessions)}
                  </button>
                ) : laterMonthWithSessions ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => selectMonth(laterMonthWithSessions)}
                  >
                    Jump to {formatShortYearMonthLabel(laterMonthWithSessions)}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={selectAll}
                >
                  View All ({attributeFilteredSessions.length})
                </button>
              </div>
            </div>
          )
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Date / Time (PT)</th>
                  <th>Class</th>
                  <th>Location / Duration</th>
                  <th>Students Attended</th>
                  <th className="text-right">Rate / Total</th>
                  <th className="text-right">Actions</th>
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
                      {sess.effectiveDuration && (
                        <span className="sub-text tabular">
                          {sess.effectiveDuration} min
                        </span>
                      )}
                    </td>
                    <td>
                      {sess.students.length > 0 ? (
                        <div className="chips">
                          {sess.students.map((st) => (
                            <Link
                              key={st.id}
                              href={`/students/${st.id}`}
                              className="badge badge-green"
                            >
                              {st.name}
                            </Link>
                          ))}
                        </div>
                      ) : (
                        <span className="sub-text">No attendees recorded</span>
                      )}
                    </td>
                    <td className="text-right tabular">
                      <strong>
                        {formatCurrency(sess.effectiveRatePerStudent)}/ea
                      </strong>
                      {sess.pricePerStudentOverride !== null && (
                        <span
                          className="badge badge-brass badge-compact"
                          style={{ marginLeft: 5 }}
                        >
                          custom
                        </span>
                      )}
                      {sess.students.length > 0 && (
                        <span className="sub-text">
                          {formatCurrency(
                            sess.effectiveRatePerStudent * sess.students.length
                          )}{" "}
                          total
                        </span>
                      )}
                    </td>
                    <td>
                      <div className="table-actions">
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={!dbReady}
                          onClick={() => startEdit(sess)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={!dbReady || deletingId === sess.id}
                          onClick={() => handleDelete(sess)}
                        >
                          {deletingId === sess.id ? "…" : "Delete"}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {editingSession && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-session-modal-title"
          onClick={closeModal}
        >
          <div
            className="modal-panel"
            style={{ maxWidth: 620 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <h2 id="edit-session-modal-title" className="modal-title">
                  Edit Session
                </h2>
                <div className="sub-text tabular">
                  {editingSession.title ??
                    editingSession.className ??
                    "Deleted class"}{" "}
                  · {formatDateTime(editingSession.datetime)}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={closeModal}
              >
                Close
              </button>
            </div>
            <form
              className="modal-body section-stack"
              onSubmit={handleSubmitEdit}
            >
              {modalError && (
                <div
                  className="banner banner-err"
                  role="alert"
                  style={{ marginBottom: 0 }}
                >
                  <span>{modalError}</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setModalError(null)}
                  >
                    Dismiss
                  </button>
                </div>
              )}

              <div className="chips">
                <span className="badge badge-neutral tabular">
                  {selectedStudentIds.length} attended · {duration} min ·{" "}
                  {formatCurrency(previewRate)}/student
                  {validOverride !== null ? " (custom)" : " (auto)"}
                </span>
              </div>

              <div className="form-grid-2">
                <div className="form-field">
                  <label htmlFor="edit-sess-class" className="form-label">
                    Class
                  </label>
                  <select
                    id="edit-sess-class"
                    className="select"
                    value={classId}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      const prevClass =
                        classes.find((c) => String(c.id) === classId) ?? null;
                      const nextClass =
                        classes.find((c) => String(c.id) === nextVal) ?? null;
                      setClassId(nextVal);
                      const trimmedTitle = title.trim();
                      if (
                        nextClass &&
                        (!trimmedTitle ||
                          trimmedTitle === prevClass?.name ||
                          trimmedTitle === editingSession.className)
                      ) {
                        setTitle(nextClass.name);
                      }
                    }}
                  >
                    <option value="">None (ad-hoc / irregular)</option>
                    {classes.map((cls) => (
                      <option key={cls.id} value={String(cls.id)}>
                        {cls.name} ({formatClassSchedulesSummary(cls.schedules)})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="form-field">
                  <label htmlFor="edit-sess-dt" className="form-label">
                    Date &amp; Time (Pacific) *
                  </label>
                  <input
                    id="edit-sess-dt"
                    type="datetime-local"
                    className="input tabular"
                    required
                    value={dateTime}
                    onChange={(e) => setDateTime(e.target.value)}
                  />
                </div>

                <div className="form-field form-field-full">
                  <label htmlFor="edit-sess-title" className="form-label">
                    Title
                  </label>
                  <input
                    id="edit-sess-title"
                    type="text"
                    maxLength={120}
                    className="input"
                    placeholder={
                      selectedClass?.name ?? "e.g. Makeup lesson / Private prep"
                    }
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </div>

                <div className="form-field">
                  <label htmlFor="edit-sess-rate" className="form-label">
                    Rate Override ($/student)
                  </label>
                  <input
                    id="edit-sess-rate"
                    type="number"
                    step="0.01"
                    min="0"
                    className="input tabular"
                    placeholder={
                      autoRate > 0
                        ? `Auto (${formatCurrency(autoRate)})`
                        : "Auto"
                    }
                    value={priceOverride}
                    onChange={(e) => setPriceOverride(e.target.value)}
                  />
                  <span className="form-hint">
                    Leave blank for auto rate — 60m: 1→$80, 2→$45, 3→$40, 4–5→$35,
                    6+→$30 · 30m: 1→$45, 2→$35, 3–4→$30, 5+→$25.
                  </span>
                </div>

                <div className="form-field">
                  <span className="form-label">Duration</span>
                  <div
                    role="group"
                    aria-label="Session duration"
                    style={{ display: "flex", gap: 8, flexWrap: "wrap" }}
                  >
                    {ALLOWED_DURATIONS.map((mins) => (
                      <button
                        key={mins}
                        type="button"
                        className={`btn btn-sm tabular${
                          duration === mins ? " btn-primary" : " btn-secondary"
                        }`}
                        aria-pressed={duration === mins}
                        onClick={() => setDuration(mins)}
                      >
                        {mins} min
                      </button>
                    ))}
                  </div>
                </div>

                <div className="form-field form-field-full">
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    <span className="form-label">Attendees</span>
                    <div style={{ display: "flex", gap: 6 }}>
                      {selectedClass && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={selectEnrolledForClass}
                        >
                          Select enrolled
                        </button>
                      )}
                      {selectedStudentIds.length > 0 && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => setSelectedStudentIds([])}
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="checkbox-grid">
                    {students
                      .filter(
                        (st) => st.isActive || selectedStudentIds.includes(st.id)
                      )
                      .map((st) => {
                        const checked = selectedStudentIds.includes(st.id);
                        return (
                          <label
                            key={st.id}
                            className={`checkbox-pill${
                              checked ? " checkbox-pill-active" : ""
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleStudent(st.id)}
                            />
                            <span>
                              {st.name}
                              {!st.isActive ? " (inactive)" : ""}
                            </span>
                          </label>
                        );
                      })}
                  </div>
                </div>
              </div>

              <div className="form-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={closeModal}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={!dbReady || saving}
                >
                  {saving ? "Saving…" : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
