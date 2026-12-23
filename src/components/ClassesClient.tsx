"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import DbBanner from "@/components/DbBanner";
import WeeklyScheduleGrid from "@/components/WeeklyScheduleGrid";
import { formatScheduleSlot } from "@/lib/format";
import {
  CLASS_LOCATIONS,
  CLASS_TYPE_SUGGESTIONS,
  WEEKDAYS,
  type ClassDto,
  type ClassLocation,
  type DatabaseStatus,
} from "@/lib/types";

interface Props {
  dbStatus: DatabaseStatus;
  initialClasses: ClassDto[];
}

interface ScheduleSlotDraft {
  dayOfWeek: number;
  startTime: string;
}

interface ClassFormState {
  id: number | null;
  name: string;
  type: string;
  location: ClassLocation;
  capacity: string;
  duration: string;
  schedules: ScheduleSlotDraft[];
}

const EMPTY_FORM: ClassFormState = {
  id: null,
  name: "",
  type: "general",
  location: "online",
  capacity: "8",
  duration: "60",
  schedules: [],
};

export default function ClassesClient({ dbStatus, initialClasses }: Props) {
  const router = useRouter();
  const dbReady = dbStatus.status === "connected";
  const formCardRef = useRef<HTMLElement | null>(null);

  const [form, setForm] = useState<ClassFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  function startEdit(cls: ClassDto) {
    setError(null);
    setForm({
      id: cls.id,
      name: cls.name,
      type: cls.type,
      location: cls.location,
      capacity: String(cls.capacity),
      duration: String(cls.duration),
      schedules: cls.schedules.map((s) => ({
        dayOfWeek: s.dayOfWeek,
        startTime: s.startTime,
      })),
    });
    formCardRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function addScheduleSlot() {
    setForm((prev) => {
      const usedDays = new Set(prev.schedules.map((s) => s.dayOfWeek));
      const nextDay =
        WEEKDAYS.find((d) => !usedDays.has(d.value))?.value ?? 1;
      return {
        ...prev,
        schedules: [...prev.schedules, { dayOfWeek: nextDay, startTime: "19:00" }],
      };
    });
  }

  function updateScheduleSlot(
    index: number,
    patch: Partial<ScheduleSlotDraft>
  ) {
    setForm((prev) => ({
      ...prev,
      schedules: prev.schedules.map((slot, i) =>
        i === index ? { ...slot, ...patch } : slot
      ),
    }));
  }

  function removeScheduleSlot(index: number) {
    setForm((prev) => ({
      ...prev,
      schedules: prev.schedules.filter((_, i) => i !== index),
    }));
  }

  function resetForm() {
    setError(null);
    setForm(EMPTY_FORM);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        type: form.type.trim(),
        location: form.location,
        capacity: Number(form.capacity),
        duration: Number(form.duration),
        schedules: form.schedules.map((s) => ({
          dayOfWeek: Number(s.dayOfWeek),
          startTime: s.startTime,
        })),
      };
      const url = form.id === null ? "/api/classes" : `/api/classes/${form.id}`;
      const method = form.id === null ? "POST" : "PATCH";
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to save class.");
        return;
      }
      resetForm();
      router.refresh();
    } catch {
      setError("Network error while saving class.");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(cls: ClassDto) {
    const confirmed = window.confirm(
      `Delete class "${cls.name}"? Enrolled students will be unassigned and past sessions will keep their attendance records.`
    );
    if (!confirmed) return;

    setDeletingId(cls.id);
    setError(null);
    try {
      const res = await fetch(`/api/classes/${cls.id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to delete class.");
        return;
      }
      if (form.id === cls.id) resetForm();
      router.refresh();
    } catch {
      setError("Network error while deleting class.");
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="section-stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="page-title">Classes</h1>
          <p className="page-subtitle">
            Define group and private chess classes with focus area, location,
            capacity, and duration.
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

      <section className="card card-padded" ref={formCardRef}>
        <h2 className="card-title" style={{ marginBottom: 14 }}>
          {form.id === null ? "Add Class" : "Edit Class"}
        </h2>
        <form onSubmit={handleSubmit}>
          <div className="form-grid">
            <div className="form-field">
              <label htmlFor="c-name" className="form-label">
                Class Name *
              </label>
              <input
                id="c-name"
                type="text"
                className="input"
                required
                placeholder="e.g. Saturday Endgame Lab"
                value={form.name}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, name: e.target.value }))
                }
              />
            </div>

            <div className="form-field">
              <label htmlFor="c-type" className="form-label">
                Type *
              </label>
              <input
                id="c-type"
                list="class-type-options"
                className="input"
                required
                placeholder="general, endgame, middlegame…"
                value={form.type}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, type: e.target.value }))
                }
              />
              <datalist id="class-type-options">
                {CLASS_TYPE_SUGGESTIONS.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </div>

            <div className="form-field">
              <label htmlFor="c-loc" className="form-label">
                Location *
              </label>
              <select
                id="c-loc"
                className="select"
                value={form.location}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    location: e.target.value as ClassLocation,
                  }))
                }
              >
                {CLASS_LOCATIONS.map((loc) => (
                  <option key={loc} value={loc}>
                    {loc}
                  </option>
                ))}
              </select>
            </div>

            <div className="form-field">
              <label htmlFor="c-cap" className="form-label">
                Capacity *
              </label>
              <input
                id="c-cap"
                type="number"
                min={1}
                max={500}
                required
                className="input tabular"
                value={form.capacity}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, capacity: e.target.value }))
                }
              />
            </div>

            <div className="form-field">
              <label htmlFor="c-dur" className="form-label">
                Duration (min) *
              </label>
              <input
                id="c-dur"
                type="number"
                min={15}
                max={480}
                required
                className="input tabular"
                value={form.duration}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, duration: e.target.value }))
                }
              />
            </div>

            <div className="form-field form-field-full">
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  flexWrap: "wrap",
                }}
              >
                <span className="form-label">Typical Weekly Schedule (Pacific Time)</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={addScheduleSlot}
                >
                  + Add Time Slot
                </button>
              </div>
              {form.schedules.length === 0 ? (
                <p className="form-hint">
                  Optional & subject to change — leave blank for Flexible /
                  Unscheduled classes. Updating a class&apos;s usual slot never
                  alters past sessions.
                </p>
              ) : (
                <>
                  <div className="schedule-slot-list">
                    {form.schedules.map((slot, index) => (
                      <div key={index} className="schedule-slot-row">
                        <label
                          htmlFor={`c-slot-day-${index}`}
                          className="sr-only"
                        >
                          Weekday for slot {index + 1}
                        </label>
                        <select
                          id={`c-slot-day-${index}`}
                          className="select"
                          value={slot.dayOfWeek}
                          onChange={(e) =>
                            updateScheduleSlot(index, {
                              dayOfWeek: Number(e.target.value),
                            })
                          }
                        >
                          {WEEKDAYS.map((day) => (
                            <option key={day.value} value={day.value}>
                              {day.label}
                            </option>
                          ))}
                        </select>
                        <label
                          htmlFor={`c-slot-time-${index}`}
                          className="sr-only"
                        >
                          Start time for slot {index + 1}
                        </label>
                        <input
                          id={`c-slot-time-${index}`}
                          type="time"
                          step={60}
                          required
                          className="input tabular"
                          value={slot.startTime}
                          onChange={(e) =>
                            updateScheduleSlot(index, {
                              startTime: e.target.value,
                            })
                          }
                        />
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => removeScheduleSlot(index)}
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                  <p className="form-hint">
                    Subject to change — used for the Typical Week overview only;
                    past sessions stay unchanged.
                  </p>
                </>
              )}
            </div>
          </div>

          <div className="form-actions">
            {form.id !== null && (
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
              disabled={!dbReady || saving}
            >
              {saving
                ? "Saving…"
                : form.id === null
                  ? "Create Class"
                  : "Save Changes"}
            </button>
          </div>
        </form>
      </section>

      <WeeklyScheduleGrid
        classes={initialClasses}
        editingClassId={form.id}
        onEditClass={startEdit}
      />

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">All Classes</h2>
          <span className="card-subtitle tabular">
            {initialClasses.length} class{initialClasses.length === 1 ? "" : "es"}
          </span>
        </div>
        {initialClasses.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-title">No classes yet</div>
            <p className="empty-state-desc" style={{ marginBottom: 0 }}>
              Create your first class above (e.g. general, endgame, middlegame,
              online or in person) to assign students and log sessions.
            </p>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Typical Schedule</th>
                  <th>Type</th>
                  <th>Location</th>
                  <th className="text-right">Enrolled / Capacity</th>
                  <th className="text-right">Duration</th>
                  <th className="text-right">Sessions</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {initialClasses.map((cls) => {
                  const full = cls.enrolledCount >= cls.capacity;
                  return (
                    <tr key={cls.id}>
                      <td>
                        <strong>{cls.name}</strong>
                      </td>
                      <td>
                        {cls.schedules.length === 0 ? (
                          <span className="badge badge-neutral">Flexible</span>
                        ) : (
                          <div className="chips">
                            {cls.schedules.map((s) => (
                              <span
                                key={s.id}
                                className="badge badge-brass tabular"
                              >
                                {formatScheduleSlot(s)}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td>
                        <span className="badge badge-green">{cls.type}</span>
                      </td>
                      <td>
                        <span
                          className={`badge ${
                            cls.location === "online"
                              ? "badge-info"
                              : "badge-neutral"
                          }`}
                        >
                          {cls.location}
                        </span>
                      </td>
                      <td className="text-right tabular">
                        <span
                          className={`badge ${
                            full ? "badge-warn" : "badge-neutral"
                          }`}
                        >
                          {cls.enrolledCount} / {cls.capacity}
                        </span>
                      </td>
                      <td className="text-right tabular">{cls.duration} min</td>
                      <td className="text-right tabular">{cls.sessionCount}</td>
                      <td>
                        <div className="table-actions">
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => startEdit(cls)}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            disabled={deletingId === cls.id}
                            onClick={() => handleDelete(cls)}
                          >
                            {deletingId === cls.id ? "…" : "Delete"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
