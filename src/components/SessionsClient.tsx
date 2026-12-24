"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import DbBanner from "@/components/DbBanner";
import { getEffectiveSessionRate, getTieredSessionRate } from "@/lib/billing";
import {
  formatClassSchedulesSummary,
  formatCurrency,
  formatDateTime,
  formatScheduleSlot,
  getUsualSessionDateTimeInput,
  localDateTimeInputToIso,
  toLocalDateTimeInputValue,
} from "@/lib/format";
import type { ClassDto, DatabaseStatus, SessionDto } from "@/lib/types";

interface StudentOption {
  id: number;
  name: string;
  classIds: number[];
}

interface Props {
  dbStatus: DatabaseStatus;
  initialSessions: SessionDto[];
  classes: ClassDto[];
  students: StudentOption[];
  initialClassId?: string;
  initialDateTime?: string;
}

export default function SessionsClient({
  dbStatus,
  initialSessions,
  classes,
  students,
  initialClassId,
  initialDateTime,
}: Props) {
  const router = useRouter();
  const dbReady = dbStatus.status === "connected";

  const matchedInitialClass = initialClassId
    ? classes.find((c) => String(c.id) === initialClassId)
    : undefined;
  const defaultClass = matchedInitialClass ?? classes[0];
  const validInitialDateTime =
    initialDateTime && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(initialDateTime)
      ? initialDateTime
      : null;

  const [editingId, setEditingId] = useState<number | null>(null);
  const [classId, setClassId] = useState<string>(
    defaultClass ? String(defaultClass.id) : ""
  );
  const [dateTime, setDateTime] = useState(
    () => validInitialDateTime ?? toLocalDateTimeInputValue()
  );
  const [selectedStudentIds, setSelectedStudentIds] = useState<number[]>(() => {
    if (!defaultClass) return [];
    return students
      .filter((s) => s.classIds.includes(defaultClass.id))
      .map((s) => s.id);
  });
  const [priceOverride, setPriceOverride] = useState("");

  const [filterClassId, setFilterClassId] = useState("all");
  const [filterStudentId, setFilterStudentId] = useState("all");
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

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
  const autoRate = getTieredSessionRate(selectedStudentIds.length);
  const previewRate = getEffectiveSessionRate(
    selectedStudentIds.length,
    validOverride
  );

  const filteredSessions = useMemo(() => {
    return initialSessions.filter((s) => {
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
  }, [initialSessions, filterClassId, filterStudentId]);

  function handleClassChange(nextClassId: string) {
    setClassId(nextClassId);
    if (editingId === null) {
      const numericId = Number(nextClassId);
      if (numericId > 0) {
        setSelectedStudentIds(
          students.filter((s) => s.classIds.includes(numericId)).map((s) => s.id)
        );
      } else {
        setSelectedStudentIds([]);
      }
    }
  }

  function toggleStudent(studentId: number) {
    setSelectedStudentIds((prev) =>
      prev.includes(studentId)
        ? prev.filter((id) => id !== studentId)
        : [...prev, studentId]
    );
  }

  function selectEnrolledForClass() {
    const numericId = Number(classId);
    if (!numericId) return;
    setSelectedStudentIds(
      students.filter((s) => s.classIds.includes(numericId)).map((s) => s.id)
    );
  }

  function startEdit(session: SessionDto) {
    setError(null);
    setEditingId(session.id);
    setClassId(session.classId !== null ? String(session.classId) : "");
    setDateTime(toLocalDateTimeInputValue(session.datetime));
    setSelectedStudentIds([...session.studentIds]);
    setPriceOverride(
      session.pricePerStudentOverride !== null
        ? session.pricePerStudentOverride.toFixed(2)
        : ""
    );
  }

  function resetForm() {
    setError(null);
    setEditingId(null);
    const defaultCls = classes[0];
    setClassId(defaultCls ? String(defaultCls.id) : "");
    setDateTime(toLocalDateTimeInputValue());
    setSelectedStudentIds(
      defaultCls
        ? students
            .filter((s) => s.classIds.includes(defaultCls.id))
            .map((s) => s.id)
        : []
    );
    setPriceOverride("");
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!classId) {
      setError("Please select a class (create one on the Calendar page first).");
      return;
    }

    if (
      trimmedOverride !== "" &&
      (!Number.isFinite(Number(trimmedOverride)) || Number(trimmedOverride) < 0)
    ) {
      setError("Rate override must be 0 or greater, or left blank for auto pricing.");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        classId: Number(classId),
        studentIds: selectedStudentIds,
        datetime: localDateTimeInputToIso(dateTime),
        pricePerStudent:
          trimmedOverride === "" ? null : Number(trimmedOverride),
      };
      const url =
        editingId === null ? "/api/sessions" : `/api/sessions/${editingId}`;
      const method = editingId === null ? "POST" : "PATCH";
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to save session.");
        return;
      }
      resetForm();
      router.refresh();
    } catch {
      setError("Network error while saving session.");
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
      if (editingId === session.id) resetForm();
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
            Log manual coaching sessions and record which students attended.
          </p>
        </div>
      </div>

      <DbBanner dbStatus={dbStatus} />

      {error && (
        <div className="banner banner-err" role="alert" style={{ marginBottom: 0 }}>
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
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
            marginBottom: 14,
            flexWrap: "wrap",
          }}
        >
          <h2 className="card-title">
            {editingId === null ? "Log Manual Session" : "Edit Session"}
          </h2>
          {selectedClass && (
            <span
              className={`badge tabular ${
                selectedStudentIds.length > selectedClass.capacity
                  ? "badge-warn"
                  : "badge-neutral"
              }`}
            >
              {selectedStudentIds.length} / {selectedClass.capacity} attendees ·{" "}
              {formatCurrency(previewRate)}/student
              {validOverride !== null ? " (custom)" : " (auto)"}
            </span>
          )}
        </div>

        <form onSubmit={handleSubmit}>
          <div className="form-grid-2">
            <div className="form-field">
              <label htmlFor="sess-class" className="form-label">
                Class *
              </label>
              <select
                id="sess-class"
                className="select"
                required
                value={classId}
                onChange={(e) => handleClassChange(e.target.value)}
              >
                <option value="">Select a class…</option>
                {classes.map((cls) => (
                  <option key={cls.id} value={String(cls.id)}>
                    {cls.name} ({formatClassSchedulesSummary(cls.schedules)})
                  </option>
                ))}
              </select>
              {classes.length === 0 && (
                <span className="form-hint">
                  <Link
                    href="/calendar#all-classes"
                    style={{ color: "var(--accent)", textDecoration: "underline" }}
                  >
                    Create a class first
                  </Link>{" "}
                  before logging sessions.
                </span>
              )}
            </div>

            <div className="form-field">
              <label htmlFor="sess-dt" className="form-label">
                Date & Time *
              </label>
              <input
                id="sess-dt"
                type="datetime-local"
                className="input tabular"
                required
                value={dateTime}
                onChange={(e) => setDateTime(e.target.value)}
              />
              {selectedClass && selectedClass.schedules.length > 0 && (
                <div className="usual-time-bar">
                  <span className="usual-time-label">Use usual time:</span>
                  {selectedClass.schedules.map((slot) => (
                    <button
                      key={slot.id}
                      type="button"
                      className="btn btn-secondary btn-sm tabular"
                      onClick={() =>
                        setDateTime(getUsualSessionDateTimeInput(slot))
                      }
                    >
                      {formatScheduleSlot(slot)}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="form-field">
              <label htmlFor="sess-rate" className="form-label">
                Rate Override ($/student)
              </label>
              <input
                id="sess-rate"
                type="number"
                step="0.01"
                min="0"
                className="input tabular"
                placeholder={
                  autoRate > 0 ? `Auto (${formatCurrency(autoRate)})` : "Auto"
                }
                value={priceOverride}
                onChange={(e) => setPriceOverride(e.target.value)}
              />
              <span className="form-hint">
                Auto: 1→$80, 2→$45, 3→$40, 4–5→$35, 6+→$30. Leave blank for
                automatic pricing (use 0 for free makeup).
              </span>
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
              {students.length === 0 ? (
                <p className="form-hint">
                  No students on roster yet.{" "}
                  <Link
                    href="/"
                    style={{ color: "var(--accent)", textDecoration: "underline" }}
                  >
                    Add students
                  </Link>{" "}
                  to mark attendance.
                </p>
              ) : (
                <div className="checkbox-grid">
                  {students.map((st) => {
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
                        <span>{st.name}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="form-actions">
            {editingId !== null && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={resetForm}
              >
                Cancel Edit
              </button>
            )}
            <button
              type="submit"
              className="btn btn-primary"
              disabled={!dbReady || saving || classes.length === 0}
            >
              {saving
                ? "Saving…"
                : editingId === null
                  ? "Log Session"
                  : "Save Changes"}
            </button>
          </div>
        </form>
      </section>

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
            {students.map((st) => (
              <option key={st.id} value={String(st.id)}>
                {st.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Session Log</h2>
          <span className="card-subtitle tabular">
            {filteredSessions.length} session
            {filteredSessions.length === 1 ? "" : "s"}
          </span>
        </div>
        {filteredSessions.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-title">No sessions logged</div>
            <p className="empty-state-desc" style={{ marginBottom: 0 }}>
              Use the form above to manually log a completed or scheduled
              session with student attendance.
            </p>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Date / Time</th>
                  <th>Class</th>
                  <th>Location / Duration</th>
                  <th>Students Attended</th>
                  <th className="text-right">Rate / Total</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredSessions.map((sess) => (
                  <tr key={sess.id}>
                    <td className="tabular">{formatDateTime(sess.datetime)}</td>
                    <td>
                      <strong>{sess.className ?? "Deleted class"}</strong>
                      {sess.classType && (
                        <span className="sub-text">{sess.classType}</span>
                      )}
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
                      {sess.classDuration && (
                        <span className="sub-text tabular">
                          {sess.classDuration} min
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
                          onClick={() => startEdit(sess)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={deletingId === sess.id}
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
    </div>
  );
}
