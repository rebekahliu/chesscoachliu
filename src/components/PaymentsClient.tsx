"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import DbBanner from "@/components/DbBanner";
import StudentBillingModal from "@/components/StudentBillingModal";
import {
  formatShortYearMonthLabel,
  formatYearMonthLabel,
  shiftYearMonthKey,
} from "@/lib/billing";
import {
  formatCurrency,
  formatDateTime,
  localDateTimeInputToIso,
  toLocalDateTimeInputValue,
} from "@/lib/format";
import {
  PAYMENT_SOURCES,
  type BalanceStatus,
  type DatabaseStatus,
  type PaymentDto,
  type PaymentsBookkeepingPayloadDto,
  type PaymentSource,
  type StudentMonthlyBalanceDto,
  type StudentOptionItem,
} from "@/lib/types";

interface Props {
  dbStatus: DatabaseStatus;
  bookkeeping: PaymentsBookkeepingPayloadDto;
  students: StudentOptionItem[];
  initialStudentId?: number | null;
}

type StatusFilter = "active" | "owes" | "overpaid" | "settled" | "all";
type SortField =
  | "status"
  | "name"
  | "priorBalance"
  | "classes"
  | "charged"
  | "paid"
  | "endingBalance";

const SOURCE_LABELS: Record<PaymentSource, string> = {
  paypal: "PayPal",
  zelle: "Zelle",
  cash: "Cash",
};

function defaultDateTimeForMonth(
  selectedMonth: string,
  currentMonth: string
): string {
  if (selectedMonth === currentMonth) {
    return toLocalDateTimeInputValue();
  }
  const [yStr, mStr] = selectedMonth.split("-");
  const year = Number(yStr);
  const month = Number(mStr);
  const lastDay = new Date(year, month, 0).getDate();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${year}-${pad(month)}-${pad(lastDay)}T12:00`;
}

function statusSortRank(status: BalanceStatus): number {
  if (status === "owes") return 0;
  if (status === "overpaid") return 1;
  return 2;
}

export default function PaymentsClient({
  dbStatus,
  bookkeeping,
  students,
  initialStudentId = null,
}: Props) {
  const router = useRouter();
  const dbReady = dbStatus.status === "connected";
  const {
    selectedMonth,
    currentMonth,
    studentRows,
    kpis,
    monthPayments,
    monthlyEarnings,
    yearlyEarnings,
  } = bookkeeping;

  // Filters & sorting
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("active");
  const [search, setSearch] = useState("");
  const [sortField, setSortField] = useState<SortField>("status");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  // Modals
  const [selectedStudentId, setSelectedStudentId] = useState<number | null>(
    initialStudentId
  );
  const [payModalOpen, setPayModalOpen] = useState(false);
  const [editingPaymentId, setEditingPaymentId] = useState<number | null>(null);
  const activeStudentOptions = useMemo(
    () => students.filter((s) => s.isActive),
    [students]
  );
  const inactiveStudentOptions = useMemo(
    () => students.filter((s) => !s.isActive),
    [students]
  );
  const defaultStudentOption = activeStudentOptions[0] ?? students[0];

  const [payStudentId, setPayStudentId] = useState<string>(
    defaultStudentOption ? String(defaultStudentOption.id) : ""
  );
  const [payAmount, setPayAmount] = useState("");
  const [paySource, setPaySource] = useState<PaymentSource>("zelle");
  const [payDateTime, setPayDateTime] = useState(() =>
    defaultDateTimeForMonth(selectedMonth, currentMonth)
  );
  const [payNote, setPayNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Collapsed secondary sections
  const [historyOpen, setHistoryOpen] = useState(false);
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const [ledgerSourceFilter, setLedgerSourceFilter] = useState("all");

  // Sync Escape key for Record Payment modal
  useEffect(() => {
    if (!payModalOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setPayModalOpen(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [payModalOpen]);

  const selectedStudentRow = useMemo(
    () =>
      selectedStudentId === null
        ? null
        : (studentRows.find((r) => r.studentId === selectedStudentId) ?? null),
    [studentRows, selectedStudentId]
  );

  const monthLabel = formatYearMonthLabel(selectedMonth);
  const selectedYear = selectedMonth.slice(0, 4);
  const selectedYearSummary = yearlyEarnings.find((y) => y.year === selectedYear);

  function navigateToMonth(nextMonth: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(nextMonth)) return;
    const params = new URLSearchParams();
    params.set("month", nextMonth);
    if (selectedStudentId !== null) {
      params.set("student", String(selectedStudentId));
    }
    router.push(`/payments?${params.toString()}`);
  }

  function handleSort(field: SortField) {
    if (sortField === field) {
      setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      setSortDir(field === "name" || field === "status" ? "asc" : "desc");
    }
  }

  function sortIndicator(field: SortField): string {
    if (sortField !== field) return "";
    return sortDir === "asc" ? " ↑" : " ↓";
  }

  const allVisibleCount = useMemo(
    () =>
      studentRows.filter((row) => row.isActive || row.hasActivityOrBalance)
        .length,
    [studentRows]
  );

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = studentRows.filter((row) => {
      if (statusFilter === "active" && !row.hasActivityOrBalance) return false;
      if (statusFilter === "owes" && row.status !== "owes") return false;
      if (statusFilter === "overpaid" && row.status !== "overpaid") return false;
      if (statusFilter === "settled") {
        if (!row.hasActivityOrBalance || row.status !== "settled") return false;
      }
      if (statusFilter === "all" && !row.isActive && !row.hasActivityOrBalance) {
        return false;
      }
      if (q && !row.studentName.toLowerCase().includes(q)) return false;
      return true;
    });

    const dir = sortDir === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      switch (sortField) {
        case "status": {
          const rDiff = statusSortRank(a.status) - statusSortRank(b.status);
          if (rDiff !== 0) return rDiff * dir;
          if (a.status === "owes") {
            const cmp = a.endingBalance - b.endingBalance;
            if (cmp !== 0) return cmp * dir;
          } else if (a.status === "overpaid") {
            const cmp = b.endingBalance - a.endingBalance;
            if (cmp !== 0) return cmp * dir;
          }
          return a.studentName.localeCompare(b.studentName);
        }
        case "name":
          return a.studentName.localeCompare(b.studentName) * dir;
        case "priorBalance":
          return (a.priorBalance - b.priorBalance) * dir || a.studentName.localeCompare(b.studentName);
        case "classes":
          return (a.monthSessionCount - b.monthSessionCount) * dir || a.studentName.localeCompare(b.studentName);
        case "charged":
          return (a.monthCharged - b.monthCharged) * dir || a.studentName.localeCompare(b.studentName);
        case "paid":
          return (a.monthPaid - b.monthPaid) * dir || a.studentName.localeCompare(b.studentName);
        case "endingBalance":
          return (a.endingBalance - b.endingBalance) * dir || a.studentName.localeCompare(b.studentName);
      }
    });
  }, [studentRows, statusFilter, search, sortField, sortDir]);

  const filteredTotals = useMemo(() => {
    let chargedCents = 0;
    let paidCents = 0;
    let endingCents = 0;
    let priorCents = 0;
    let classesCount = 0;
    for (const r of filteredRows) {
      priorCents += Math.round(r.priorBalance * 100);
      chargedCents += Math.round(r.monthCharged * 100);
      paidCents += Math.round(r.monthPaid * 100);
      endingCents += Math.round(r.endingBalance * 100);
      classesCount += r.monthSessionCount;
    }
    return {
      priorBalance: priorCents / 100,
      classesCount,
      charged: chargedCents / 100,
      paid: paidCents / 100,
      endingBalance: endingCents / 100,
    };
  }, [filteredRows]);

  const filteredLedgerPayments = useMemo(() => {
    if (ledgerSourceFilter === "all") return monthPayments;
    return monthPayments.filter((p) => p.source === ledgerSourceFilter);
  }, [monthPayments, ledgerSourceFilter]);

  function openNewPaymentModal(presetStudent?: StudentMonthlyBalanceDto) {
    setError(null);
    setEditingPaymentId(null);
    if (presetStudent) {
      setPayStudentId(String(presetStudent.studentId));
      setPayAmount(
        presetStudent.status === "owes"
          ? Math.abs(presetStudent.endingBalance).toFixed(2)
          : ""
      );
    } else {
      setPayStudentId(defaultStudentOption ? String(defaultStudentOption.id) : "");
      setPayAmount("");
    }
    setPaySource("zelle");
    setPayDateTime(defaultDateTimeForMonth(selectedMonth, currentMonth));
    setPayNote("");
    setPayModalOpen(true);
  }

  function openEditPaymentModal(p: PaymentDto) {
    setError(null);
    setEditingPaymentId(p.id);
    setPayStudentId(String(p.studentId));
    setPayAmount(p.amount.toFixed(2));
    setPaySource(p.source);
    setPayDateTime(toLocalDateTimeInputValue(p.datetime));
    setPayNote(p.note ?? "");
    setPayModalOpen(true);
  }

  async function handleSavePayment(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!payStudentId) {
      setError("Please select a student.");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        studentId: Number(payStudentId),
        amount: Number(payAmount),
        source: paySource,
        datetime: localDateTimeInputToIso(payDateTime),
        note: payNote.trim() || null,
      };
      const url =
        editingPaymentId === null
          ? "/api/payments"
          : `/api/payments/${editingPaymentId}`;
      const method = editingPaymentId === null ? "POST" : "PATCH";
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to save payment.");
        return;
      }
      setPayModalOpen(false);
      router.refresh();
    } catch {
      setError("Network error while saving payment.");
    } finally {
      setSaving(false);
    }
  }

  async function handleDeletePayment(p: PaymentDto) {
    const confirmed = window.confirm(
      `Delete ${formatCurrency(p.amount)} payment from ${p.studentName}?`
    );
    if (!confirmed) return;

    setDeletingId(p.id);
    setError(null);
    try {
      const res = await fetch(`/api/payments/${p.id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to delete payment.");
        return;
      }
      router.refresh();
    } catch {
      setError("Network error while deleting payment.");
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="section-stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="page-title">Payments</h1>
          <p className="page-subtitle">
            Monthly bookkeeping — click any student row to inspect classes and
            payments.
          </p>
        </div>

        <div className="month-controls">
          <div className="month-switcher">
            <button
              type="button"
              className="month-switcher-btn"
              aria-label="Previous month"
              onClick={() => navigateToMonth(shiftYearMonthKey(selectedMonth, -1))}
            >
              ‹
            </button>
            <input
              type="month"
              className="month-input tabular"
              aria-label="Select billing month"
              value={selectedMonth}
              onChange={(e) => {
                if (e.target.value) navigateToMonth(e.target.value);
              }}
            />
            <button
              type="button"
              className="month-switcher-btn"
              aria-label="Next month"
              onClick={() => navigateToMonth(shiftYearMonthKey(selectedMonth, 1))}
            >
              ›
            </button>
          </div>
          {selectedMonth !== currentMonth && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => navigateToMonth(currentMonth)}
            >
              This Month
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={!dbReady || students.length === 0}
            onClick={() => openNewPaymentModal()}
          >
            + Record Payment
          </button>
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

      {/* Selected Month KPI Strip */}
      <section className="kpi-grid" style={{ marginBottom: 0 }}>
        <div className="kpi-card">
          <div className="kpi-label">Earned (Billed)</div>
          <div className="kpi-value">{formatCurrency(kpis.earned)}</div>
          <div className="kpi-meta tabular">
            {kpis.sessionCount} session{kpis.sessionCount === 1 ? "" : "s"} ·{" "}
            {kpis.attendanceCount} attendance
            {kpis.attendanceCount === 1 ? "" : "s"}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Collected</div>
          <div className="kpi-value">{formatCurrency(kpis.collected)}</div>
          <div className="kpi-meta tabular">
            Zelle {formatCurrency(kpis.bySource.zelle)} · PayPal{" "}
            {formatCurrency(kpis.bySource.paypal)} · Cash{" "}
            {formatCurrency(kpis.bySource.cash)}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Total Owed</div>
          <div
            className={`kpi-value ${kpis.totalOwed > 0 ? "kpi-value-owes" : ""}`}
          >
            {formatCurrency(kpis.totalOwed)}
          </div>
          <div className="kpi-meta tabular">
            {kpis.owesCount} student{kpis.owesCount === 1 ? "" : "s"} owe
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Total Overpaid</div>
          <div
            className={`kpi-value ${
              kpis.totalOverpaid > 0 ? "kpi-value-overpaid" : ""
            }`}
          >
            {formatCurrency(kpis.totalOverpaid)}
          </div>
          <div className="kpi-meta tabular">
            {kpis.overpaidCount} student{kpis.overpaidCount === 1 ? "" : "s"}{" "}
            with credit
          </div>
        </div>
      </section>

      {/* Primary Monthly Student Summary Card */}
      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">{monthLabel} Student Summary</h2>
            <p className="card-subtitle">
              Auto pricing (per hr): 1 → $80 · 2 → $45 · 3 → $40 · 4–5 → $35 ·
              6+ → $30 per student, prorated by session duration. Balances roll
              over month to month.
            </p>
          </div>
          <div style={{ minWidth: 210 }}>
            <label htmlFor="pay-student-search" className="sr-only">
              Search student
            </label>
            <input
              id="pay-student-search"
              type="search"
              className="input"
              placeholder="Search student…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            padding: "12px 20px",
            borderBottom: "1px solid var(--border-subtle)",
            flexWrap: "wrap",
          }}
        >
          <div className="filter-pills" role="group" aria-label="Balance filter">
            {(
              [
                ["active", "Active", kpis.activeStudentCount],
                ["owes", "Owes", kpis.owesCount],
                ["overpaid", "Overpaid", kpis.overpaidCount],
                ["settled", "Settled", kpis.settledActiveCount],
                ["all", "All", allVisibleCount],
              ] as const
            ).map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                className={`filter-pill${
                  statusFilter === key ? " filter-pill-active" : ""
                }`}
                onClick={() => setStatusFilter(key)}
              >
                <span>{label}</span>
                <span className="filter-pill-count tabular">{count}</span>
              </button>
            ))}
          </div>
          <span className="card-subtitle tabular">
            Showing {filteredRows.length} student
            {filteredRows.length === 1 ? "" : "s"}
          </span>
        </div>

        {filteredRows.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-title">
              {statusFilter === "active" && !search.trim()
                ? `No billing activity in ${monthLabel}`
                : "No matching students"}
            </div>
            <p className="empty-state-desc">
              {statusFilter === "active" && !search.trim()
                ? "No students have classes, payments, or carried-over balances for this month yet."
                : "Try switching the filter or clearing your search."}
            </p>
            <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
              {statusFilter !== "all" && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setStatusFilter("all");
                    setSearch("");
                  }}
                >
                  Show all students
                </button>
              )}
              <Link href="/sessions" className="btn btn-secondary btn-sm">
                Log a Session
              </Link>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!dbReady || students.length === 0}
                onClick={() => openNewPaymentModal()}
              >
                + Record Payment
              </button>
            </div>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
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
                      onClick={() => handleSort("priorBalance")}
                    >
                      Prior Balance{sortIndicator("priorBalance")}
                    </button>
                  </th>
                  <th className="text-right">
                    <button
                      type="button"
                      className="th-sort-btn th-sort-btn-right"
                      onClick={() => handleSort("classes")}
                    >
                      Classes{sortIndicator("classes")}
                    </button>
                  </th>
                  <th className="text-right">
                    <button
                      type="button"
                      className="th-sort-btn th-sort-btn-right"
                      onClick={() => handleSort("charged")}
                    >
                      Charges{sortIndicator("charged")}
                    </button>
                  </th>
                  <th className="text-right">
                    <button
                      type="button"
                      className="th-sort-btn th-sort-btn-right"
                      onClick={() => handleSort("paid")}
                    >
                      Paid{sortIndicator("paid")}
                    </button>
                  </th>
                  <th className="text-right">
                    <button
                      type="button"
                      className="th-sort-btn th-sort-btn-right"
                      onClick={() => handleSort("status")}
                    >
                      Balance / Status{sortIndicator("status")}
                    </button>
                  </th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.map((row) => (
                  <tr
                    key={row.studentId}
                    className="row-clickable"
                    onClick={() => setSelectedStudentId(row.studentId)}
                  >
                    <td>
                      <strong className="student-link">
                        {row.studentName}
                      </strong>
                      {!row.isActive && (
                        <span
                          className="badge badge-neutral badge-compact"
                          style={{ marginLeft: 6 }}
                        >
                          Inactive
                        </span>
                      )}
                    </td>
                    <td className="text-right tabular">
                      {row.priorBalance > 0 ? (
                        <span className="balance-overpaid">
                          +{formatCurrency(row.priorBalance)}
                        </span>
                      ) : row.priorBalance < 0 ? (
                        <span className="balance-owes">
                          -{formatCurrency(Math.abs(row.priorBalance))}
                        </span>
                      ) : (
                        <span className="balance-settled">—</span>
                      )}
                    </td>
                    <td className="text-right tabular">
                      {row.monthSessionCount > 0 ? row.monthSessionCount : "—"}
                    </td>
                    <td className="text-right tabular">
                      {row.monthCharged > 0
                        ? formatCurrency(row.monthCharged)
                        : "—"}
                    </td>
                    <td className="text-right tabular">
                      {row.monthPaid > 0 ? formatCurrency(row.monthPaid) : "—"}
                    </td>
                    <td className="text-right tabular">
                      {row.status === "owes" ? (
                        <span className="badge badge-err">
                          Owes {formatCurrency(Math.abs(row.endingBalance))}
                        </span>
                      ) : row.status === "overpaid" ? (
                        <span className="badge badge-green">
                          Overpaid {formatCurrency(row.endingBalance)}
                        </span>
                      ) : (
                        <span className="badge badge-neutral">Settled</span>
                      )}
                    </td>
                    <td
                      onClick={(e) => {
                        e.stopPropagation();
                      }}
                    >
                      <div className="table-actions">
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => setSelectedStudentId(row.studentId)}
                        >
                          View
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={!dbReady}
                          onClick={() => openNewPaymentModal(row)}
                        >
                          + Pay
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>Totals ({filteredRows.length})</td>
                  <td className="text-right tabular">
                    {filteredTotals.priorBalance > 0
                      ? `+${formatCurrency(filteredTotals.priorBalance)}`
                      : filteredTotals.priorBalance < 0
                        ? `-${formatCurrency(Math.abs(filteredTotals.priorBalance))}`
                        : "—"}
                  </td>
                  <td className="text-right tabular">
                    {filteredTotals.classesCount}
                  </td>
                  <td className="text-right tabular">
                    {formatCurrency(filteredTotals.charged)}
                  </td>
                  <td className="text-right tabular">
                    {formatCurrency(filteredTotals.paid)}
                  </td>
                  <td className="text-right tabular">
                    {filteredTotals.endingBalance < 0 ? (
                      <span className="balance-owes">
                        Net owes{" "}
                        {formatCurrency(Math.abs(filteredTotals.endingBalance))}
                      </span>
                    ) : filteredTotals.endingBalance > 0 ? (
                      <span className="balance-overpaid">
                        Net credit{" "}
                        {formatCurrency(filteredTotals.endingBalance)}
                      </span>
                    ) : (
                      <span className="balance-settled">$0.00</span>
                    )}
                  </td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>

      {/* Collapsed Secondary Section: Earnings History (Monthly & Yearly) */}
      <section className="card">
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
              Earnings History (Monthly &amp; Yearly)
            </span>
          </span>
          <span className="collapsible-meta tabular">
            {selectedYearSummary
              ? `${selectedYear} YTD: ${formatCurrency(selectedYearSummary.earned)} earned · ${formatCurrency(selectedYearSummary.collected)} collected`
              : `${monthlyEarnings.length} month${monthlyEarnings.length === 1 ? "" : "s"} recorded`}
          </span>
        </button>

        {historyOpen && (
          <div className="collapsible-body">
            {monthlyEarnings.length === 0 ? (
              <p
                style={{
                  fontSize: "0.88rem",
                  color: "var(--ink-muted)",
                  margin: 0,
                }}
              >
                No historical sessions or payments recorded yet.
              </p>
            ) : (
              <div className="section-stack" style={{ gap: 22 }}>
                <div>
                  <h3 className="history-subheading">Yearly Summary</h3>
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Year</th>
                          <th className="text-right">Sessions</th>
                          <th className="text-right">Earned (Billed)</th>
                          <th className="text-right">Collected</th>
                          <th className="text-right">Zelle</th>
                          <th className="text-right">PayPal</th>
                          <th className="text-right">Cash</th>
                        </tr>
                      </thead>
                      <tbody>
                        {yearlyEarnings.map((y) => (
                          <tr key={y.year}>
                            <td>
                              <strong>{y.year}</strong>
                            </td>
                            <td className="text-right tabular">
                              {y.sessionCount}
                            </td>
                            <td className="text-right tabular">
                              {formatCurrency(y.earned)}
                            </td>
                            <td className="text-right tabular">
                              <strong>{formatCurrency(y.collected)}</strong>
                            </td>
                            <td className="text-right tabular">
                              {formatCurrency(y.bySource.zelle)}
                            </td>
                            <td className="text-right tabular">
                              {formatCurrency(y.bySource.paypal)}
                            </td>
                            <td className="text-right tabular">
                              {formatCurrency(y.bySource.cash)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div>
                  <h3 className="history-subheading">
                    Monthly Breakdown (click a month to open)
                  </h3>
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Month</th>
                          <th className="text-right">Sessions</th>
                          <th className="text-right">Attendances</th>
                          <th className="text-right">Earned (Billed)</th>
                          <th className="text-right">Collected</th>
                          <th className="text-right">Net</th>
                        </tr>
                      </thead>
                      <tbody>
                        {monthlyEarnings.map((m) => {
                          const net = m.collected - m.earned;
                          const isCurrent = m.month === selectedMonth;
                          return (
                            <tr
                              key={m.month}
                              className="row-clickable"
                              style={
                                isCurrent
                                  ? { background: "var(--accent-soft)" }
                                  : undefined
                              }
                              onClick={() => navigateToMonth(m.month)}
                            >
                              <td>
                                <strong className="student-link">
                                  {formatShortYearMonthLabel(m.month)}
                                </strong>
                                {isCurrent && (
                                  <span
                                    className="badge badge-green badge-compact"
                                    style={{ marginLeft: 8 }}
                                  >
                                    viewing
                                  </span>
                                )}
                              </td>
                              <td className="text-right tabular">
                                {m.sessionCount}
                              </td>
                              <td className="text-right tabular">
                                {m.attendanceCount}
                              </td>
                              <td className="text-right tabular">
                                {formatCurrency(m.earned)}
                              </td>
                              <td className="text-right tabular">
                                <strong>{formatCurrency(m.collected)}</strong>
                              </td>
                              <td className="text-right tabular">
                                {net > 0 ? (
                                  <span className="balance-overpaid">
                                    +{formatCurrency(net)}
                                  </span>
                                ) : net < 0 ? (
                                  <span className="balance-owes">
                                    -{formatCurrency(Math.abs(net))}
                                  </span>
                                ) : (
                                  <span className="balance-settled">$0.00</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Collapsed Secondary Section: Month Payments Ledger */}
      <section className="card">
        <button
          type="button"
          className={`collapsible-header${
            ledgerOpen ? " collapsible-header-open" : ""
          }`}
          aria-expanded={ledgerOpen}
          onClick={() => setLedgerOpen((prev) => !prev)}
        >
          <span className="collapsible-left">
            <span
              className={`collapsible-chevron${
                ledgerOpen ? " collapsible-chevron-open" : ""
              }`}
              aria-hidden="true"
            >
              ▸
            </span>
            <span className="card-title">{monthLabel} Payments Ledger</span>
          </span>
          <span className="collapsible-meta tabular">
            {monthPayments.length} payment
            {monthPayments.length === 1 ? "" : "s"} ·{" "}
            {formatCurrency(kpis.collected)}
          </span>
        </button>

        {ledgerOpen && (
          <div className="collapsible-body-flush">
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                padding: "12px 20px",
                borderBottom: "1px solid var(--border-subtle)",
                flexWrap: "wrap",
              }}
            >
              <div style={{ minWidth: 160 }}>
                <label htmlFor="ledger-source-filter" className="sr-only">
                  Filter ledger by source
                </label>
                <select
                  id="ledger-source-filter"
                  className="select"
                  value={ledgerSourceFilter}
                  onChange={(e) => setLedgerSourceFilter(e.target.value)}
                >
                  <option value="all">All sources</option>
                  {PAYMENT_SOURCES.map((src) => (
                    <option key={src} value={src}>
                      {SOURCE_LABELS[src]}
                    </option>
                  ))}
                </select>
              </div>
              <span className="card-subtitle tabular">
                {filteredLedgerPayments.length} record
                {filteredLedgerPayments.length === 1 ? "" : "s"}
              </span>
            </div>

            {filteredLedgerPayments.length === 0 ? (
              <div className="empty-state">
                <div className="empty-state-title">
                  No payments in {monthLabel}
                </div>
                <p className="empty-state-desc" style={{ marginBottom: 0 }}>
                  Click &ldquo;+ Record Payment&rdquo; above to add a payment.
                </p>
              </div>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Date / Time</th>
                      <th>Student</th>
                      <th>Source</th>
                      <th>Note</th>
                      <th className="text-right">Amount</th>
                      <th className="text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredLedgerPayments.map((p) => (
                      <tr key={p.id}>
                        <td className="tabular">{formatDateTime(p.datetime)}</td>
                        <td>
                          <button
                            type="button"
                            className="student-link"
                            style={{
                              background: "none",
                              border: "none",
                              padding: 0,
                              cursor: "pointer",
                            }}
                            onClick={() => setSelectedStudentId(p.studentId)}
                          >
                            {p.studentName}
                          </button>
                        </td>
                        <td>
                          <span
                            className={`badge ${
                              p.source === "paypal"
                                ? "badge-info"
                                : p.source === "zelle"
                                  ? "badge-green"
                                  : "badge-neutral"
                            }`}
                          >
                            {SOURCE_LABELS[p.source]}
                          </span>
                        </td>
                        <td className="month-note-cell" title={p.note ?? ""}>
                          {p.note || "—"}
                        </td>
                        <td className="text-right tabular">
                          <strong>{formatCurrency(p.amount)}</strong>
                        </td>
                        <td>
                          <div className="table-actions">
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => openEditPaymentModal(p)}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              disabled={deletingId === p.id}
                              onClick={() => handleDeletePayment(p)}
                            >
                              {deletingId === p.id ? "…" : "Delete"}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Student Monthly Statement Modal */}
      {selectedStudentRow && (
        <StudentBillingModal
          key={`${selectedStudentRow.studentId}-${selectedMonth}`}
          studentRow={selectedStudentRow}
          selectedMonth={selectedMonth}
          currentMonth={currentMonth}
          dbReady={dbReady}
          onClose={() => setSelectedStudentId(null)}
          onNavigateMonth={navigateToMonth}
          onDataChanged={() => router.refresh()}
        />
      )}

      {/* Standalone Record / Edit Payment Modal */}
      {payModalOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="record-payment-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPayModalOpen(false);
          }}
        >
          <div className="modal-panel">
            <div className="modal-header">
              <h2 id="record-payment-title" className="modal-title">
                {editingPaymentId === null ? "Record Payment" : "Edit Payment"}
              </h2>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setPayModalOpen(false)}
              >
                ✕ Close
              </button>
            </div>
            <div className="modal-body">
              <form onSubmit={handleSavePayment}>
                <div className="form-grid-2">
                  <div className="form-field form-field-full">
                    <label htmlFor="pay-modal-student" className="form-label">
                      Student *
                    </label>
                    <select
                      id="pay-modal-student"
                      className="select"
                      required
                      value={payStudentId}
                      onChange={(e) => setPayStudentId(e.target.value)}
                    >
                      <option value="">Select a student…</option>
                      {inactiveStudentOptions.length > 0 ? (
                        <>
                          {activeStudentOptions.length > 0 && (
                            <optgroup label="Active Students">
                              {activeStudentOptions.map((st) => (
                                <option key={st.id} value={String(st.id)}>
                                  {st.name}
                                </option>
                              ))}
                            </optgroup>
                          )}
                          <optgroup label="Inactive Students">
                            {inactiveStudentOptions.map((st) => (
                              <option key={st.id} value={String(st.id)}>
                                {st.name}
                              </option>
                            ))}
                          </optgroup>
                        </>
                      ) : (
                        students.map((st) => (
                          <option key={st.id} value={String(st.id)}>
                            {st.name}
                          </option>
                        ))
                      )}
                    </select>
                  </div>

                  <div className="form-field">
                    <label htmlFor="pay-modal-amount" className="form-label">
                      Amount ($) *
                    </label>
                    <input
                      id="pay-modal-amount"
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      className="input tabular"
                      placeholder="100.00"
                      value={payAmount}
                      onChange={(e) => setPayAmount(e.target.value)}
                    />
                  </div>

                  <div className="form-field">
                    <label htmlFor="pay-modal-source" className="form-label">
                      Source *
                    </label>
                    <select
                      id="pay-modal-source"
                      className="select"
                      value={paySource}
                      onChange={(e) =>
                        setPaySource(e.target.value as PaymentSource)
                      }
                    >
                      {PAYMENT_SOURCES.map((src) => (
                        <option key={src} value={src}>
                          {SOURCE_LABELS[src]}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="form-field form-field-full">
                    <label htmlFor="pay-modal-datetime" className="form-label">
                      Date &amp; Time *
                    </label>
                    <input
                      id="pay-modal-datetime"
                      type="datetime-local"
                      required
                      className="input tabular"
                      value={payDateTime}
                      onChange={(e) => setPayDateTime(e.target.value)}
                    />
                  </div>

                  <div className="form-field form-field-full">
                    <label htmlFor="pay-modal-note" className="form-label">
                      Note (optional)
                    </label>
                    <input
                      id="pay-modal-note"
                      type="text"
                      maxLength={240}
                      className="input"
                      placeholder="e.g. December classes, sibling discount"
                      value={payNote}
                      onChange={(e) => setPayNote(e.target.value)}
                    />
                  </div>
                </div>

                <div className="form-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setPayModalOpen(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={!dbReady || saving}
                  >
                    {saving
                      ? "Saving…"
                      : editingPaymentId === null
                        ? "Record Payment"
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
