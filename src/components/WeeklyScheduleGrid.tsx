"use client";

import Link from "next/link";
import { useMemo } from "react";
import { formatTimeRange, timeToMinutes } from "@/lib/format";
import { WEEKDAYS, type ClassDto, type ClassScheduleDto } from "@/lib/types";

interface Props {
  classes: ClassDto[];
  editingClassId: number | null;
  onEditClass: (cls: ClassDto) => void;
}

interface DayEvent {
  key: string;
  cls: ClassDto;
  slot: ClassScheduleDto;
  startMin: number;
  endMin: number;
}

interface PositionedDayEvent extends DayEvent {
  colIndex: number;
  colCount: number;
}

const HOUR_HEIGHT = 64;
const DEFAULT_MIN_HOUR = 9;
const DEFAULT_MAX_HOUR = 23;

function formatHourLabel(hour24: number): string {
  if (hour24 === 0 || hour24 === 24) return "12 AM";
  if (hour24 === 12) return "12 PM";
  return hour24 > 12 ? `${hour24 - 12} PM` : `${hour24} AM`;
}

function layoutDayEvents(events: DayEvent[]): PositionedDayEvent[] {
  if (events.length === 0) return [];

  const sorted = [...events].sort((a, b) => {
    if (a.startMin !== b.startMin) return a.startMin - b.startMin;
    return b.endMin - b.startMin - (a.endMin - a.startMin);
  });

  const positioned: PositionedDayEvent[] = [];
  let cluster: DayEvent[] = [];
  let clusterMaxEnd = -1;

  function flushCluster() {
    if (cluster.length === 0) return;
    const colEndTimes: number[] = [];
    const assignments: { event: DayEvent; colIndex: number }[] = [];

    for (const ev of cluster) {
      let assigned = -1;
      for (let i = 0; i < colEndTimes.length; i++) {
        if (colEndTimes[i] <= ev.startMin) {
          assigned = i;
          break;
        }
      }
      if (assigned === -1) {
        assigned = colEndTimes.length;
        colEndTimes.push(ev.endMin);
      } else {
        colEndTimes[assigned] = ev.endMin;
      }
      assignments.push({ event: ev, colIndex: assigned });
    }

    const colCount = Math.max(1, colEndTimes.length);
    for (const item of assignments) {
      positioned.push({
        ...item.event,
        colIndex: item.colIndex,
        colCount,
      });
    }

    cluster = [];
    clusterMaxEnd = -1;
  }

  for (const ev of sorted) {
    if (cluster.length > 0 && ev.startMin >= clusterMaxEnd) {
      flushCluster();
    }
    cluster.push(ev);
    clusterMaxEnd = Math.max(clusterMaxEnd, ev.endMin);
  }
  flushCluster();

  return positioned;
}

export default function WeeklyScheduleGrid({
  classes,
  editingClassId,
  onEditClass,
}: Props) {
  const {
    eventsByDay,
    unscheduledClasses,
    totalSlots,
    minHour,
    maxHour,
  } = useMemo(() => {
    const byDay = new Map<number, DayEvent[]>();
    for (const d of WEEKDAYS) {
      byDay.set(d.value, []);
    }

    const unscheduled: ClassDto[] = [];
    let slotCount = 0;
    let earliestStart = DEFAULT_MIN_HOUR * 60;
    let latestEnd = DEFAULT_MAX_HOUR * 60;
    let hasScheduled = false;

    for (const cls of classes) {
      if (cls.schedules.length === 0) {
        unscheduled.push(cls);
        continue;
      }
      for (const slot of cls.schedules) {
        const startMin = timeToMinutes(slot.startTime);
        const rawEndMin = startMin + Math.max(15, cls.duration);
        const endMin = Math.min(24 * 60, rawEndMin);
        const dayEvents = byDay.get(slot.dayOfWeek);
        if (!dayEvents) continue;

        dayEvents.push({
          key: `${cls.id}-${slot.id}-${slot.dayOfWeek}-${slot.startTime}`,
          cls,
          slot,
          startMin,
          endMin,
        });
        slotCount++;

        if (!hasScheduled) {
          hasScheduled = true;
          earliestStart = startMin;
          latestEnd = endMin;
        } else {
          earliestStart = Math.min(earliestStart, startMin);
          latestEnd = Math.max(latestEnd, endMin);
        }
      }
    }

    const computedMinHour = hasScheduled
      ? Math.max(0, Math.min(DEFAULT_MIN_HOUR, Math.floor(earliestStart / 60) - 1))
      : DEFAULT_MIN_HOUR;
    const computedMaxHour = hasScheduled
      ? Math.min(24, Math.max(DEFAULT_MAX_HOUR, Math.ceil(latestEnd / 60) + 1))
      : DEFAULT_MAX_HOUR;

    const laidOut = new Map<number, PositionedDayEvent[]>();
    for (const d of WEEKDAYS) {
      laidOut.set(d.value, layoutDayEvents(byDay.get(d.value) ?? []));
    }

    return {
      eventsByDay: laidOut,
      unscheduledClasses: unscheduled,
      totalSlots: slotCount,
      minHour: computedMinHour,
      maxHour: computedMaxHour,
    };
  }, [classes]);

  const hours = useMemo(() => {
    const list: number[] = [];
    for (let h = minHour; h < maxHour; h++) {
      list.push(h);
    }
    return list;
  }, [minHour, maxHour]);

  const gridHeight = hours.length * HOUR_HEIGHT;

  return (
    <section className="card">
      <div className="card-header">
        <div>
          <h2 className="card-title">Typical Week</h2>
          <span className="card-subtitle tabular">
            {totalSlots} weekly slot{totalSlots === 1 ? "" : "s"} · Pacific Time
            {unscheduledClasses.length > 0
              ? ` · ${unscheduledClasses.length} flexible`
              : ""}
          </span>
        </div>
        <div className="week-legend">
          <span className="week-legend-item">
            <span className="week-legend-dot week-legend-dot-inperson" />
            In person
          </span>
          <span className="week-legend-item">
            <span className="week-legend-dot week-legend-dot-online" />
            Online
          </span>
          <span className="week-legend-hint">Click any slot to edit</span>
          <Link href="/calendar" className="btn btn-secondary btn-sm">
            Open Weekly Calendar →
          </Link>
        </div>
      </div>

      {totalSlots === 0 ? (
        <div className="empty-state" style={{ padding: "28px 24px" }}>
          <div className="empty-state-title">No recurring slots scheduled</div>
          <p className="empty-state-desc" style={{ marginBottom: 0 }}>
            Add a weekday and start time on any class above to populate your
            Sunday–Saturday overview.
          </p>
        </div>
      ) : (
        <div className="week-grid-wrap">
          <div className="week-grid">
            <div className="week-head-row">
              <div className="week-time-head" />
              {WEEKDAYS.map((day) => {
                const count = (eventsByDay.get(day.value) ?? []).length;
                return (
                  <div key={day.value} className="week-day-head">
                    <span className="week-day-short">{day.short}</span>
                    {count > 0 && (
                      <span className="week-day-count tabular">{count}</span>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="week-body" style={{ height: gridHeight }}>
              <div className="week-time-col" aria-hidden="true">
                {hours.map((hour, idx) => (
                  <div
                    key={hour}
                    className="week-time-slot"
                    style={{ height: HOUR_HEIGHT }}
                  >
                    <span
                      className={`week-time-label tabular${
                        idx === 0 ? " week-time-label-first" : ""
                      }`}
                    >
                      {formatHourLabel(hour)}
                    </span>
                  </div>
                ))}
              </div>

              {WEEKDAYS.map((day) => {
                const dayEvents = eventsByDay.get(day.value) ?? [];
                return (
                  <div key={day.value} className="week-day-col">
                    {hours.map((hour) => (
                      <div
                        key={hour}
                        className="week-hour-cell"
                        style={{ height: HOUR_HEIGHT }}
                      />
                    ))}

                    {dayEvents.map((ev) => {
                      const topPx =
                        ((ev.startMin - minHour * 60) / 60) * HOUR_HEIGHT;
                      const durationMin = Math.max(15, ev.endMin - ev.startMin);
                      const heightPx = Math.max(
                        56,
                        (durationMin / 60) * HOUR_HEIGHT - 2
                      );
                      const widthPct = 100 / ev.colCount;
                      const leftPct = ev.colIndex * widthPct;
                      const full = ev.cls.enrolledCount >= ev.cls.capacity;
                      const isEditing = editingClassId === ev.cls.id;
                      const timeLabel = formatTimeRange(
                        ev.slot.startTime,
                        ev.cls.duration
                      );

                      return (
                        <button
                          key={ev.key}
                          type="button"
                          onClick={() => onEditClass(ev.cls)}
                          className={`week-event ${
                            ev.cls.location === "online"
                              ? "week-event-online"
                              : "week-event-inperson"
                          }${isEditing ? " week-event-editing" : ""}`}
                          style={{
                            top: topPx + 1,
                            height: heightPx,
                            left: `calc(${leftPct}% + 3px)`,
                            width: `calc(${widthPct}% - 6px)`,
                          }}
                          title={`${ev.cls.name} — ${day.label} ${timeLabel} (${ev.cls.location}, ${ev.cls.enrolledCount}/${ev.cls.capacity}). Click to edit.`}
                        >
                          <div className="week-event-top">
                            <span className="week-event-time tabular">
                              {timeLabel}
                            </span>
                            {ev.colCount === 1 && (
                              <span
                                className={`week-event-cap tabular${
                                  full ? " week-event-cap-full" : ""
                                }`}
                              >
                                {ev.cls.enrolledCount}/{ev.cls.capacity}
                              </span>
                            )}
                          </div>
                          <div className="week-event-title">{ev.cls.name}</div>
                          {heightPx >= 74 && (
                            <div className="week-event-meta">
                              {ev.cls.type} · {ev.cls.location}
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {unscheduledClasses.length > 0 && (
        <div className="week-unscheduled">
          <div className="week-unscheduled-label">Flexible / Unscheduled</div>
          <div className="week-unscheduled-list">
            {unscheduledClasses.map((cls) => {
              const full = cls.enrolledCount >= cls.capacity;
              const isEditing = editingClassId === cls.id;
              return (
                <button
                  key={cls.id}
                  type="button"
                  onClick={() => onEditClass(cls)}
                  className={`week-unscheduled-card${
                    isEditing ? " week-event-editing" : ""
                  }`}
                >
                  <div className="week-unscheduled-title">{cls.name}</div>
                  <div className="week-unscheduled-meta tabular">
                    <span>{cls.type}</span>
                    <span>·</span>
                    <span>{cls.location}</span>
                    <span>·</span>
                    <span>{cls.duration} min</span>
                    <span
                      className={`badge ${
                        full ? "badge-warn" : "badge-neutral"
                      }`}
                    >
                      {cls.enrolledCount}/{cls.capacity}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
