"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import DbBanner from "@/components/DbBanner";
import {
  computeAge,
  formatCompactRelativeAge,
  formatCompactSupplementMonth,
  formatPacificDateTime,
  formatProvisionalTag,
  formatShortDate,
  formatSupplementMonth,
  getRatingRecencyTier,
} from "@/lib/format";
import type {
  ClassDto,
  DatabaseStatus,
  RatingSyncResultDto,
  StudentGender,
  StudentSummaryDto,
} from "@/lib/types";

interface Props {
  dbStatus: DatabaseStatus;
  initialStudents: StudentSummaryDto[];
  classes: ClassDto[];
  renderedAt: string;
}

type SortKey = "name" | "age" | "uscfLive" | "uscfOfficial" | "chessCom";
type SortDir = "asc" | "desc";

interface StudentFormState {
  id: number | null;
  name: string;
  gender: StudentGender | "";
  uscfId: string;
  chessComId: string;
  startDate: string;
  birthday: string;
  classIds: number[];
}

const EMPTY_FORM: StudentFormState = {
  id: null,
  name: "",
  gender: "",
  uscfId: "",
  chessComId: "",
  startDate: "",
  birthday: "",
  classIds: [],
};

function ExternalLinkIcon() {
  return (
    <svg
      className="external-link-icon"
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12.5 9v3.5a1.5 1.5 0 0 1-1.5 1.5H3.5A1.5 1.5 0 0 1 2 12.5V5a1.5 1.5 0 0 1 1.5-1.5H7" />
      <path d="M10 2h4v4" />
      <path d="M7.5 8.5 14 2" />
    </svg>
  );
}

function DeltaBadge({ delta }: { delta: number | null }) {
  if (delta === null) return null;
  if (delta > 0) {
    return (
      <span className="delta delta-up tabular" title={`Up ${delta} from previous rating`}>
        ▲ +{delta}
      </span>
    );
  }
  if (delta < 0) {
    return (
      <span className="delta delta-down tabular" title={`Down ${Math.abs(delta)} from previous rating`}>
        ▼ −{Math.abs(delta)}
      </span>
    );
  }
  return (
    <span className="delta delta-flat tabular" title="No change from previous rating">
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

function getSortValue(student: StudentSummaryDto, key: SortKey): string | number | null {
  switch (key) {
    case "name":
      return student.name.toLowerCase();
    case "age":
      return computeAge(student.birthday);
    case "uscfLive":
      return student.latestUscfCurrent?.rating ?? null;
    case "uscfOfficial":
      return student.latestUscfOfficial?.rating ?? null;
    case "chessCom":
      return student.latestChessCom?.rating ?? null;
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

  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [referenceNowMs, setReferenceNowMs] = useState(() =>
    Date.parse(renderedAt)
  );
  const nowMs = Number.isFinite(referenceNowMs)
    ? referenceNowMs
    : Date.parse(renderedAt);

  const [search, setSearch] = useState("");
  const [classFilter, setClassFilter] = useState<string>("all");
  const [genderFilter, setGenderFilter] = useState<string>("all");
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState<StudentFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<{
    tone: "ok" | "warn";
    message: string;
  } | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const latestRecordedAt = useMemo(() => {
    let latest: string | null = null;
    for (const s of initialStudents) {
      const candidates = [
        s.latestUscfCurrent?.recordedAt,
        s.latestUscfOfficial?.recordedAt,
        s.upcomingUscfOfficial?.recordedAt,
        s.latestChessCom?.recordedAt,
      ];
      for (const ts of candidates) {
        if (!ts) continue;
        if (!latest || Date.parse(ts) > Date.parse(latest)) {
          latest = ts;
        }
      }
    }
    return latest;
  }, [initialStudents]);

  const filteredStudents = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = initialStudents.filter((s) => {
      if (classFilter !== "all" && !s.classIds.includes(Number(classFilter))) {
        return false;
      }
      if (genderFilter === "unset") {
        if (s.gender !== null) return false;
      } else if (genderFilter !== "all" && s.gender !== genderFilter) {
        return false;
      }
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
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
  }, [initialStudents, search, classFilter, genderFilter, sortKey, sortDir]);

  function handleSort(nextKey: SortKey) {
    if (sortKey === nextKey) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(nextKey);
      setSortDir(nextKey === "name" ? "asc" : "desc");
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

  function openEditModal(student: StudentSummaryDto) {
    setError(null);
    setForm({
      id: student.id,
      name: student.name,
      gender: student.gender ?? "",
      uscfId: student.uscfId ?? "",
      chessComId: student.chessComId ?? "",
      startDate: student.startDate ?? "",
      birthday: student.birthday ?? "",
      classIds: [...student.classIds],
    });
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

    const payload = {
      name: form.name.trim(),
      gender: form.gender || null,
      uscfId: form.uscfId.trim() || null,
      chessComId: form.chessComId.trim() || null,
      startDate: form.startDate || null,
      birthday: form.birthday || null,
      classIds: form.classIds,
    };

    try {
      const url =
        form.id === null ? "/api/students" : `/api/students/${form.id}`;
      const method = form.id === null ? "POST" : "PATCH";
      const res = await fetch(url, {
        method,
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

  async function handleDelete(student: StudentSummaryDto) {
    const confirmed = window.confirm(
      `Delete ${student.name}? This will also remove their ratings, standings, attendance links, and payment records.`
    );
    if (!confirmed) return;

    setDeletingId(student.id);
    setError(null);
    try {
      const res = await fetch(`/api/students/${student.id}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to delete student.");
        return;
      }
      router.refresh();
    } catch {
      setError("Network error while deleting student.");
    } finally {
      setDeletingId(null);
    }
  }

  async function handleSyncAllRatings() {
    setSyncing(true);
    setSyncNotice(null);
    setError(null);
    try {
      const res = await fetch("/api/ratings/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = (await res.json().catch(() => ({}))) as Partial<RatingSyncResultDto> & {
        error?: string;
      };
      if (!res.ok) {
        setError(data.error ?? "Failed to sync ratings.");
        return;
      }

      if (data.syncedAt) {
        setLastSyncedAt(data.syncedAt);
        const syncedMs = Date.parse(data.syncedAt);
        if (Number.isFinite(syncedMs)) {
          setReferenceNowMs(syncedMs);
        }
      }

      const total = data.totalStudents ?? 0;
      const inserted = data.inserted ?? 0;
      const updated = data.updated ?? 0;
      const failed = data.failed ?? 0;

      if (total === 0) {
        setSyncNotice({
          tone: "warn",
          message:
            "No students have a USCF ID or chess.com ID configured yet.",
        });
      } else if (failed > 0) {
        const failedItems = (data.results ?? [])
          .filter((r) => r.status === "error" || r.status === "partial")
          .map((r) => {
            const failedSources: string[] = [];
            if (r.uscfError) failedSources.push("USCF");
            if (r.chessComError) failedSources.push("chess.com");
            return failedSources.length > 0
              ? `${r.studentName} (${failedSources.join(", ")})`
              : r.studentName;
          })
          .join(", ");
        setSyncNotice({
          tone: "warn",
          message: `Synced ${data.succeeded ?? 0}/${total} students: ${inserted} new, ${updated} updated. Failed: ${failedItems}.`,
        });
      } else {
        setSyncNotice({
          tone: "ok",
          message:
            inserted === 0 && updated === 0
              ? `Synced ${total} student${total === 1 ? "" : "s"} — all ratings are already up to date.`
              : `Synced ${total} student${total === 1 ? "" : "s"}: ${inserted} new rating${inserted === 1 ? "" : "s"}, ${updated} updated.`,
        });
      }
      router.refresh();
    } catch {
      setError("Network error while syncing ratings.");
    } finally {
      setSyncing(false);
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
          {(lastSyncedAt || latestRecordedAt) &&
            (() => {
              const refIso = lastSyncedAt ?? latestRecordedAt!;
              const age = formatCompactRelativeAge(refIso, nowMs);
              const tier = getRatingRecencyTier(refIso, nowMs) ?? "recent";
              const ageLabel =
                age === null ? "" : age === "now" ? "just now" : `${age} ago`;
              const text = lastSyncedAt
                ? `Last synced ${ageLabel}`
                : `Latest rating change ${ageLabel}`;
              const tooltip = lastSyncedAt
                ? `Last synced ${formatPacificDateTime(lastSyncedAt)} · Daily auto-sync runs at 6:00 AM PT`
                : `Most recent recorded rating change: ${formatPacificDateTime(refIso)} · Daily auto-sync runs at 6:00 AM PT`;
              return (
                <div className="sync-status-note tabular" title={tooltip}>
                  <span
                    className={`sync-status-dot sync-status-dot-${tier}`}
                    aria-hidden="true"
                  />
                  <span>{text}</span>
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
          >
            {syncing ? "Syncing Ratings…" : "Sync Ratings"}
          </button>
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

      <div className="toolbar toolbar-compact">
        <div className="toolbar-grow">
          <label htmlFor="student-search" className="sr-only">
            Search students
          </label>
          <input
            id="student-search"
            type="search"
            className="input"
            placeholder="Search by name, USCF ID, or chess.com ID…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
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
            {classes.map((c) => (
              <option key={c.id} value={String(c.id)}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div style={{ minWidth: 138 }}>
          <label htmlFor="gender-filter" className="sr-only">
            Filter by gender
          </label>
          <select
            id="gender-filter"
            className="select"
            value={genderFilter}
            onChange={(e) => setGenderFilter(e.target.value)}
          >
            <option value="all">All genders</option>
            <option value="female">Female</option>
            <option value="male">Male</option>
            <option value="unset">Unspecified</option>
          </select>
        </div>
      </div>

      <section className="card">
        {filteredStudents.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-title">
              {initialStudents.length === 0
                ? "No students yet"
                : "No matching students"}
            </div>
            <p className="empty-state-desc">
              {initialStudents.length === 0
                ? dbReady
                  ? "Add your first student to track USCF and chess.com ratings, recent rating changes, and national standings."
                  : "Connect your Neon PostgreSQL database to start tracking students."
                : "Try clearing your search or choosing a different class or gender filter."}
            </p>
            {initialStudents.length === 0 && dbReady && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={openAddModal}
              >
                + Add First Student
              </button>
            )}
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
                      onClick={() => handleSort("uscfLive")}
                    >
                      USCF Live{sortIndicator("uscfLive")}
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
                  <th>Standing</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredStudents.map((student) => {
                  const age = computeAge(student.birthday);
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
                  const officialTooltipParts: string[] = [];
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
                      `Recorded: ${formatPacificDateTime(official.recordedAt)}`
                    );
                  }
                  const liveTooltipParts: string[] = [];
                  if (student.uscfId) {
                    liveTooltipParts.push(`USCF ID: ${student.uscfId}`);
                  }
                  if (live) {
                    liveTooltipParts.push(
                      `Last changed: ${formatPacificDateTime(live.recordedAt)}`
                    );
                  }
                  const chessCom = student.latestChessCom;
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
                      <td
                        className="tabular"
                        title={liveTooltipParts.join(" · ") || undefined}
                      >
                        {live ? (
                          <>
                            <strong>{live.rating}</strong>
                            {liveProv && (
                              <span className="rating-meta-tag">{liveProv}</span>
                            )}
                            <DeltaBadge delta={live.delta} />
                            <RatingAgeTag
                              recordedAt={live.recordedAt}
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
                        {official ? (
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
                        ) : (
                          <span style={{ color: "var(--ink-muted)" }}>—</span>
                        )}
                      </td>
                      <td
                        className="tabular"
                        title={chessComTooltipParts.join(" · ") || undefined}
                      >
                        {chessCom && chessComUrl ? (
                          <>
                            <a
                              href={chessComUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="rating-profile-link"
                              aria-label={`Open ${student.name}'s chess.com profile (${chessComHandle})`}
                            >
                              <strong>{chessCom.rating}</strong>
                              <DeltaBadge delta={chessCom.delta} />
                              <ExternalLinkIcon />
                            </a>
                            <RatingAgeTag
                              recordedAt={chessCom.recordedAt}
                              nowMs={nowMs}
                            />
                          </>
                        ) : chessCom ? (
                          <>
                            <strong>{chessCom.rating}</strong>
                            <DeltaBadge delta={chessCom.delta} />
                            <RatingAgeTag
                              recordedAt={chessCom.recordedAt}
                              nowMs={nowMs}
                            />
                          </>
                        ) : chessComUrl ? (
                          <a
                            href={chessComUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="rating-profile-link rating-profile-link-muted"
                            aria-label={`Open ${student.name}'s chess.com profile (${chessComHandle})`}
                          >
                            <span>—</span>
                            <ExternalLinkIcon />
                          </a>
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
                      <td>
                        <div className="table-actions">
                          <Link
                            href={`/students/${student.id}`}
                            className="btn btn-secondary btn-xs"
                          >
                            View
                          </Link>
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            onClick={() => openEditModal(student)}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger btn-xs"
                            disabled={deletingId === student.id}
                            onClick={() => handleDelete(student)}
                          >
                            {deletingId === student.id ? "…" : "Delete"}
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
                {form.id === null ? "Add Student" : "Edit Student"}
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
                    {saving
                      ? "Saving…"
                      : form.id === null
                        ? "Create Student"
                        : "Save Changes"}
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
