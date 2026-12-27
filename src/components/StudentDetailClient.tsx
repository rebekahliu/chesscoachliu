"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import {
  formatShortYearMonthLabel,
  formatYearMonthLabel,
  getBalanceStatus,
  getCurrentYearMonthKey,
  shiftYearMonthKey,
  toYearMonthKey,
} from "@/lib/billing";
import {
  computeAge,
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
import { getCurrentPacificTime } from "@/lib/pacific-time";
import {
  PAYMENT_SOURCES,
  RATING_SOURCES,
  STANDING_TYPE_SUGGESTIONS,
  STUDENT_GRADE_SUGGESTIONS,
  type PaymentSource,
  type RatingDto,
  type RatingSource,
  type RatingSyncResultDto,
  type StudentDetailDto,
  type StudentGender,
} from "@/lib/types";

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
    birthday: student.birthday ?? "",
    grade: student.grade ?? "",
    city: student.city ?? "",
    classIds: student.classIds,
  });

  // Rating form state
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
  const [paymentSource, setPaymentSource] = useState<PaymentSource>("zelle");
  const [paymentDateTime, setPaymentDateTime] = useState(() =>
    toLocalDateTimeInputValue()
  );
  const [paymentNote, setPaymentNote] = useState("");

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
      birthday: student.birthday ?? "",
      grade: student.grade ?? "",
      city: student.city ?? "",
      classIds: [...student.classIds],
    });
    setEditingProfile(true);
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
    const payload: Record<string, unknown> = {
      name: profileForm.name.trim(),
      gender: profileForm.gender || null,
      isActive: profileForm.isActive,
      uscfId: profileForm.uscfId.trim() || null,
      startDate: profileForm.startDate || null,
      birthday: profileForm.birthday || null,
      grade: profileForm.grade.trim() || null,
      city: profileForm.city.trim() || null,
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
    if (!nextIsActive && student.classes.length > 0) {
      const confirmed = window.confirm(
        `Mark ${student.name} as inactive? They will be unenrolled from ${student.classes.length} class${student.classes.length === 1 ? "" : "es"} and only their current USCF rating and USCF standings will be tracked.`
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
      router.refresh();
    } catch {
      setError("Network error while adding rating.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteRating(id: number) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/ratings/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? "Failed to delete rating.");
        return;
      }
      router.refresh();
    } catch {
      setError("Network error while deleting rating.");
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

  async function deleteStanding(id: number) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/standings/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? "Failed to delete standing.");
        return;
      }
      router.refresh();
    } catch {
      setError("Network error while deleting standing.");
    } finally {
      setBusy(false);
    }
  }

  async function addPayment(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          studentId: student.id,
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

  const visibleRatings = useMemo(
    () =>
      student.isActive
        ? student.ratings
        : student.ratings.filter((r) => r.source === "USCF"),
    [student.isActive, student.ratings]
  );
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
                <input
                  id="p-city"
                  type="text"
                  className="input"
                  value={profileForm.city}
                  onChange={(e) =>
                    setProfileForm((p) => ({ ...p, city: e.target.value }))
                  }
                  placeholder="e.g. Cupertino"
                />
              </div>
              {profileForm.isActive && (
                <div className="form-field form-field-full">
                  <span className="form-label">Enrolled Classes</span>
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
                alignItems: "flex-start",
                gap: 12,
                flexWrap: "wrap",
              }}
            >
              <div>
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
                  <span>
                    Grade: <strong>{student.grade ?? "—"}</strong>
                  </span>
                  <span>
                    City: <strong>{student.city ?? "—"}</strong>
                  </span>
                </div>
                {student.isActive ? (
                  <div className="chips" style={{ marginTop: 12 }}>
                    {student.classes.length > 0 ? (
                      student.classes.map((cls) => (
                        <span key={cls.id} className="badge badge-green">
                          {cls.name} · {cls.type} ({cls.location})
                        </span>
                      ))
                    ) : (
                      <span className="badge badge-neutral">
                        No classes assigned
                      </span>
                    )}
                  </div>
                ) : (
                  <p className="form-hint" style={{ marginTop: 10 }}>
                    Inactive student — tracking current USCF rating and USCF
                    standings only.
                  </p>
                )}
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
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
          </div>
        )}
      </section>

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
              <div className="chips tabular">
                <span
                  className="badge badge-green"
                  title={
                    [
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
                    ]
                      .filter(Boolean)
                      .join(" · ") || undefined
                  }
                >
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
                </span>
                {student.isActive && latestUscfOfficial && (
                  <span
                    className="badge badge-brass"
                    title={[
                      `Last changed: ${formatPacificDateTime(latestUscfOfficial.recordedAt)}`,
                      student.uscfId
                        ? student.uscfSyncedAt
                          ? `Last synced: ${formatPacificDateTime(student.uscfSyncedAt)}`
                          : "Not synced yet"
                        : null,
                      student.uscfSyncError
                        ? `Sync error: ${student.uscfSyncError}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  >
                    Official: {latestUscfOfficial.rating}
                    {formatSupplementMonth(latestUscfOfficial.supplementDate)
                      ? ` · ${formatSupplementMonth(
                          latestUscfOfficial.supplementDate
                        )}`
                      : ""}
                  </span>
                )}
                {student.isActive && upcomingUscfOfficial && (
                  <span
                    className="badge badge-neutral"
                    title={[
                      `Last changed: ${formatPacificDateTime(upcomingUscfOfficial.recordedAt)}`,
                      student.uscfId
                        ? student.uscfSyncedAt
                          ? `Last synced: ${formatPacificDateTime(student.uscfSyncedAt)}`
                          : "Not synced yet"
                        : null,
                      student.uscfSyncError
                        ? `Sync error: ${student.uscfSyncError}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  >
                    Upcoming: {upcomingUscfOfficial.rating}
                    {formatSupplementMonth(upcomingUscfOfficial.supplementDate)
                      ? ` · ${formatSupplementMonth(
                          upcomingUscfOfficial.supplementDate
                        )}`
                      : ""}
                  </span>
                )}
                {student.isActive && (
                  <span
                    className="badge badge-info"
                    title={
                      [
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
                      ]
                        .filter(Boolean)
                        .join(" · ") || undefined
                    }
                  >
                    chess.com Rapid: {latestChessCom ?? "—"}
                  </span>
                )}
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
          {visibleRatings.length === 0 ? (
            <div className="empty-state">
              <p className="empty-state-desc" style={{ marginBottom: 0 }}>
                {student.isActive
                  ? "No ratings recorded yet."
                  : "No current USCF ratings recorded yet."}
              </p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Source</th>
                    <th>Rating</th>
                    <th>Recorded</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {visibleRatings.map((r) => {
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
                        <td className="text-right">
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            disabled={busy}
                            onClick={() => deleteRating(r.id)}
                          >
                            Delete
                          </button>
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
                      {src}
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
                    <th />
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
                      <td className="text-right">
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={busy}
                          onClick={() => deleteStanding(st.id)}
                        >
                          Delete
                        </button>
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
                          {sess.className ?? sess.title ?? "Deleted class"}
                        </strong>
                        {sess.classType ? (
                          <span className="sub-text">{sess.classType}</span>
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
                        {sess.durationOverride !== null &&
                          sess.durationOverride !== sess.classDuration && (
                            <span
                              className="badge badge-brass badge-compact"
                              style={{ marginLeft: 5 }}
                            >
                              custom
                            </span>
                          )}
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
              <h2 className="card-title">Payment History</h2>
              <p className="card-subtitle tabular" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span>
                  Paid: <strong>{formatCurrency(student.totalPaid)}</strong>
                </span>
                <span>·</span>
                <span>
                  Charged: <strong>{formatCurrency(student.totalCharged)}</strong>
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
                  return (
                    <span className="badge badge-neutral badge-compact">
                      Settled
                    </span>
                  );
                })()}
              </p>
            </div>
            <Link
              href={`/payments?student=${student.id}`}
              className="btn btn-secondary btn-sm"
            >
              Monthly Statement →
            </Link>
          </div>
          {student.payments.length === 0 ? (
            <div className="empty-state">
              <p className="empty-state-desc" style={{ marginBottom: 0 }}>
                No payments recorded yet.
              </p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Date / Time</th>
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
                      <td>
                        <span className="badge badge-neutral">{p.source}</span>
                      </td>
                      <td className="text-right tabular">
                        <strong>{formatCurrency(p.amount)}</strong>
                      </td>
                      <td className="text-right">
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={busy}
                          onClick={() => deletePayment(p.id)}
                        >
                          Delete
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
                                  {sess.className ?? sess.title ?? "Deleted class"}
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
                      <h3 className="card-title">Payment History</h3>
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
                      href={`/payments?student=${student.id}`}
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
    </div>
  );
}
