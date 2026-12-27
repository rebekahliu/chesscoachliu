"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import DbBanner from "@/components/DbBanner";
import HouseholdBillingModal from "@/components/HouseholdBillingModal";
import PendingPaymentsPanel from "@/components/PendingPaymentsPanel";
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
  type HouseholdMonthlyBalanceDto,
  type HouseholdOptionDto,
  type HouseholdPayerDto,
  type IncomingPaymentDto,
  type PaymentDto,
  type PaymentsBookkeepingPayloadDto,
  type PaymentSource,
  type ResendConfigStatusDto,
  type ResendSyncResultDto,
  type StudentOptionItem,
} from "@/lib/types";

interface Props {
  dbStatus: DatabaseStatus;
  bookkeeping: PaymentsBookkeepingPayloadDto;
  households: HouseholdOptionDto[];
  students: StudentOptionItem[];
  initialHouseholdId?: number | null;
  pendingIncomingPayments: IncomingPaymentDto[];
  householdPayers: HouseholdPayerDto[];
  resendConfig: ResendConfigStatusDto;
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

function formatHouseholdOptionLabel(h: HouseholdOptionDto): string {
  if (h.parentNames.length === 0 || h.students.length === 0) return h.label;
  return `${h.label} — ${h.students.map((s) => s.name).join(", ")}`;
}

export default function PaymentsClient({
  dbStatus,
  bookkeeping,
  households,
  students,
  initialHouseholdId = null,
  pendingIncomingPayments,
  householdPayers,
  resendConfig,
}: Props) {
  const router = useRouter();
  const dbReady = dbStatus.status === "connected";
  const {
    selectedMonth,
    currentMonth,
    householdRows,
    unassignedStudentRows,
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
  const [selectedHouseholdId, setSelectedHouseholdId] = useState<number | null>(
    initialHouseholdId
  );
  const [payModalOpen, setPayModalOpen] = useState(false);
  const [editingPaymentId, setEditingPaymentId] = useState<number | null>(null);

  const defaultHouseholdOption = households[0];
  const [payHouseholdId, setPayHouseholdId] = useState<string>(
    defaultHouseholdOption ? String(defaultHouseholdOption.id) : ""
  );
  const [payPayerName, setPayPayerName] = useState("");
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
  const [payersOpen, setPayersOpen] = useState(false);
  const [ledgerSourceFilter, setLedgerSourceFilter] = useState("all");
  const [syncingResend, setSyncingResend] = useState(false);
  const [syncMessage, setSyncMessage] = useState<{
    kind: "ok" | "err";
    text: string;
  } | null>(null);
  const [deletingPayerId, setDeletingPayerId] = useState<number | null>(null);

  useEffect(() => {
    if (!payModalOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setPayModalOpen(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [payModalOpen]);

  const selectedHouseholdRow = useMemo(
    () =>
      selectedHouseholdId === null
        ? null
        : (householdRows.find((r) => r.householdId === selectedHouseholdId) ??
          null),
    [householdRows, selectedHouseholdId]
  );

  const selectedPayHousehold = useMemo(() => {
    const id = Number(payHouseholdId);
    if (!Number.isInteger(id) || id <= 0) return null;
    return households.find((h) => h.id === id) ?? null;
  }, [households, payHouseholdId]);

  const monthLabel = formatYearMonthLabel(selectedMonth);
  const selectedYear = selectedMonth.slice(0, 4);
  const selectedYearSummary = yearlyEarnings.find((y) => y.year === selectedYear);

  function navigateToMonth(nextMonth: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(nextMonth)) return;
    const params = new URLSearchParams();
    params.set("month", nextMonth);
    if (selectedHouseholdId !== null) {
      params.set("household", String(selectedHouseholdId));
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
      householdRows.filter(
        (row) => row.hasActiveStudent || row.hasActivityOrBalance
      ).length,
    [householdRows]
  );

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = householdRows.filter((row) => {
      if (statusFilter === "active" && !row.hasActivityOrBalance) return false;
      if (statusFilter === "owes" && row.status !== "owes") return false;
      if (statusFilter === "overpaid" && row.status !== "overpaid") return false;
      if (statusFilter === "settled") {
        if (!row.hasActivityOrBalance || row.status !== "settled") return false;
      }
      if (
        statusFilter === "all" &&
        !row.hasActiveStudent &&
        !row.hasActivityOrBalance
      ) {
        return false;
      }
      if (q) {
        const labelMatch = row.householdLabel.toLowerCase().includes(q);
        const parentMatch = row.parentNames.some((pn) =>
          pn.toLowerCase().includes(q)
        );
        const studentMatch = row.students.some((st) =>
          st.name.toLowerCase().includes(q)
        );
        if (!labelMatch && !parentMatch && !studentMatch) return false;
      }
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
          return a.householdLabel.localeCompare(b.householdLabel);
        }
        case "name":
          return a.householdLabel.localeCompare(b.householdLabel) * dir;
        case "priorBalance":
          return (
            (a.priorBalance - b.priorBalance) * dir ||
            a.householdLabel.localeCompare(b.householdLabel)
          );
        case "classes":
          return (
            (a.monthSessionCount - b.monthSessionCount) * dir ||
            a.householdLabel.localeCompare(b.householdLabel)
          );
        case "charged":
          return (
            (a.monthCharged - b.monthCharged) * dir ||
            a.householdLabel.localeCompare(b.householdLabel)
          );
        case "paid":
          return (
            (a.monthPaid - b.monthPaid) * dir ||
            a.householdLabel.localeCompare(b.householdLabel)
          );
        case "endingBalance":
          return (
            (a.endingBalance - b.endingBalance) * dir ||
            a.householdLabel.localeCompare(b.householdLabel)
          );
      }
    });
  }, [householdRows, statusFilter, search, sortField, sortDir]);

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

  function openNewPaymentModal(presetHousehold?: HouseholdMonthlyBalanceDto) {
    setError(null);
    setEditingPaymentId(null);
    if (presetHousehold) {
      setPayHouseholdId(String(presetHousehold.householdId));
      setPayPayerName(
        presetHousehold.parentNames.length === 1
          ? presetHousehold.parentNames[0]
          : ""
      );
      setPayAmount(
        presetHousehold.status === "owes"
          ? Math.abs(presetHousehold.endingBalance).toFixed(2)
          : ""
      );
      setPaySource(
        presetHousehold.parentNames.length === 0 ? "cash" : "zelle"
      );
    } else {
      const def = defaultHouseholdOption;
      setPayHouseholdId(def ? String(def.id) : "");
      setPayPayerName(
        def && def.parentNames.length === 1 ? def.parentNames[0] : ""
      );
      setPayAmount("");
      setPaySource(def && def.parentNames.length === 0 ? "cash" : "zelle");
    }
    setPayDateTime(defaultDateTimeForMonth(selectedMonth, currentMonth));
    setPayNote("");
    setPayModalOpen(true);
  }

  function openEditPaymentModal(p: PaymentDto) {
    setError(null);
    setEditingPaymentId(p.id);
    setPayHouseholdId(String(p.householdId));
    setPayPayerName(p.payerName ?? "");
    setPayAmount(p.amount.toFixed(2));
    setPaySource(p.source);
    setPayDateTime(toLocalDateTimeInputValue(p.datetime));
    setPayNote(p.note ?? "");
    setPayModalOpen(true);
  }

  async function handleSavePayment(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!payHouseholdId) {
      setError("Please select a household.");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        householdId: Number(payHouseholdId),
        payerName: payPayerName.trim() || null,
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
      `Delete ${formatCurrency(p.amount)} payment from ${p.payerName || p.householdLabel}?`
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

  async function handleSyncResend() {
    setSyncingResend(true);
    setSyncMessage(null);
    setError(null);
    try {
      const res = await fetch("/api/incoming-payments/sync-resend", {
        method: "POST",
      });
      const data = (await res.json().catch(() => ({}))) as
        | (ResendSyncResultDto & { error?: string })
        | { error?: string };
      if (!res.ok) {
        setSyncMessage({
          kind: "err",
          text: data.error ?? "Failed to sync emails from Resend.",
        });
        return;
      }
      const sync = data as ResendSyncResultDto;
      if (sync.inserted > 0) {
        setSyncMessage({
          kind: "ok",
          text: `Synced ${sync.inserted} new payment email${
            sync.inserted === 1 ? "" : "s"
          }${sync.duplicates > 0 ? ` (${sync.duplicates} already imported)` : ""}.`,
        });
      } else if (sync.matchedAddress === 0) {
        setSyncMessage({
          kind: "ok",
          text: resendConfig.receivingAddress
            ? `No emails found for ${resendConfig.receivingAddress} yet.`
            : "No new payment emails found in Resend.",
        });
      } else {
        setSyncMessage({
          kind: "ok",
          text: `All caught up — ${sync.duplicates} matching email${
            sync.duplicates === 1 ? "" : "s"
          } already imported.`,
        });
      }
      router.refresh();
    } catch {
      setSyncMessage({
        kind: "err",
        text: "Network error while syncing emails from Resend.",
      });
    } finally {
      setSyncingResend(false);
    }
  }

  async function handleDeletePayerAlias(payer: HouseholdPayerDto) {
    const confirmed = window.confirm(
      `Remove remembered payer "${payer.displayLabel}" → ${payer.householdLabel}?`
    );
    if (!confirmed) return;
    setDeletingPayerId(payer.id);
    setError(null);
    try {
      const res = await fetch(`/api/household-payers/${payer.id}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to remove remembered payer.");
        return;
      }
      router.refresh();
    } catch {
      setError("Network error while removing remembered payer.");
    } finally {
      setDeletingPayerId(null);
    }
  }

  return (
    <div className="section-stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="page-title">Payments</h1>
          <p className="page-subtitle">
            Monthly household bookkeeping — click any household row to inspect
            classes, parents, and payments.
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
          {resendConfig.configured && pendingIncomingPayments.length === 0 && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!dbReady || syncingResend}
              onClick={handleSyncResend}
              title={
                resendConfig.receivingAddress
                  ? `Sync forwarded emails sent to ${resendConfig.receivingAddress}`
                  : "Sync forwarded emails from Resend"
              }
            >
              {syncingResend ? "Syncing…" : "Sync Emails"}
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={!dbReady || households.length === 0}
            onClick={() => openNewPaymentModal()}
          >
            + Record Payment
          </button>
        </div>
      </div>

      <DbBanner dbStatus={dbStatus} />

      <PendingPaymentsPanel
        items={pendingIncomingPayments}
        households={households}
        students={students}
        resendConfig={resendConfig}
        dbReady={dbReady}
        syncing={syncingResend}
        syncMessage={syncMessage}
        onSync={handleSyncResend}
        onDismissSyncMessage={() => setSyncMessage(null)}
        onDataChanged={() => router.refresh()}
      />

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
            {kpis.owesCount} household{kpis.owesCount === 1 ? "" : "s"} owe
            {kpis.unassignedOwedCount > 0
              ? ` · ${kpis.unassignedOwedCount} unassigned`
              : ""}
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
            {kpis.overpaidCount} household
            {kpis.overpaidCount === 1 ? "" : "s"} with credit
          </div>
        </div>
      </section>

      {/* Primary Monthly Household Summary Card */}
      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">{monthLabel} Household Summary</h2>
            <p className="card-subtitle">
              Auto pricing (per student) — 60m: 1 → $80 · 2 → $45 · 3 → $40 ·
              4–5 → $35 · 6+ → $30 | 30m: 1 → $45 · 2 → $35 · 3–4 → $30 · 5+ →
              $25. Sibling charges and parent payments roll up into each
              household balance.
            </p>
          </div>
          <div style={{ minWidth: 230 }}>
            <label htmlFor="pay-household-search" className="sr-only">
              Search parent or student
            </label>
            <input
              id="pay-household-search"
              type="search"
              className="input"
              placeholder="Search parent or student…"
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
                ["active", "Active", kpis.activeHouseholdCount],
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
            Showing {filteredRows.length} household
            {filteredRows.length === 1 ? "" : "s"}
          </span>
        </div>

        {filteredRows.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-title">
              {households.length === 0
                ? "No households created yet"
                : statusFilter === "active" && !search.trim()
                  ? `No household billing activity in ${monthLabel}`
                  : "No matching households"}
            </div>
            <p className="empty-state-desc">
              {households.length === 0
                ? "Open any student profile to add parent names and create a household."
                : statusFilter === "active" && !search.trim()
                  ? "No households have classes, payments, or carried-over balances for this month yet."
                  : "Try switching the filter or clearing your search."}
            </p>
            <div
              style={{
                display: "flex",
                gap: 8,
                justifyContent: "center",
                flexWrap: "wrap",
              }}
            >
              {statusFilter !== "all" && households.length > 0 && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setStatusFilter("all");
                    setSearch("");
                  }}
                >
                  Show all households
                </button>
              )}
              <Link href="/" className="btn btn-secondary btn-sm">
                Go to Students
              </Link>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!dbReady || households.length === 0}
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
                      Household{sortIndicator("name")}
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
                    key={row.householdId}
                    className="row-clickable"
                    onClick={() => setSelectedHouseholdId(row.householdId)}
                  >
                    <td>
                      <strong className="student-link">
                        {row.householdLabel}
                      </strong>
                      {row.students.length > 0 ? (
                        <span className="sub-text">
                          {row.parentNames.length === 0
                            ? "Cash / no parent listed"
                            : row.students.map((st) => st.name).join(", ")}
                        </span>
                      ) : (
                        <span className="sub-text">No students linked</span>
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
                          onClick={() => setSelectedHouseholdId(row.householdId)}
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

      {/* Unassigned Students (Need Household) */}
      {unassignedStudentRows.length > 0 && (
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">
                Students Without a Household ({unassignedStudentRows.length})
              </h2>
              <p className="card-subtitle">
                Assign each student to a household from their profile so their
                session charges roll up to parents. Unpaid charges below are
                already included in Total Owed.
              </p>
            </div>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Student</th>
                  <th className="text-right">Prior Unpaid</th>
                  <th className="text-right">Classes ({monthLabel})</th>
                  <th className="text-right">Month Charges</th>
                  <th className="text-right">Total Unpaid</th>
                  <th className="text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {unassignedStudentRows.map((u) => (
                  <tr key={u.studentId}>
                    <td>
                      <Link
                        href={`/students/${u.studentId}`}
                        className="student-link"
                      >
                        <strong>{u.studentName}</strong>
                      </Link>
                      {!u.isActive && (
                        <span
                          className="badge badge-neutral badge-compact"
                          style={{ marginLeft: 6 }}
                        >
                          Inactive
                        </span>
                      )}
                    </td>
                    <td className="text-right tabular">
                      {u.priorCharged > 0
                        ? formatCurrency(u.priorCharged)
                        : "—"}
                    </td>
                    <td className="text-right tabular">
                      {u.monthSessionCount > 0 ? u.monthSessionCount : "—"}
                    </td>
                    <td className="text-right tabular">
                      {u.monthCharged > 0
                        ? formatCurrency(u.monthCharged)
                        : "—"}
                    </td>
                    <td className="text-right tabular">
                      {u.totalUnpaid > 0 ? (
                        <span className="badge badge-err">
                          {formatCurrency(u.totalUnpaid)}
                        </span>
                      ) : (
                        <span className="balance-settled">—</span>
                      )}
                    </td>
                    <td className="text-right">
                      <Link
                        href={`/students/${u.studentId}`}
                        className="btn btn-secondary btn-sm"
                      >
                        Assign Household →
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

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
                      <th>Household</th>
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
                              textAlign: "left",
                            }}
                            onClick={() => setSelectedHouseholdId(p.householdId)}
                          >
                            {p.householdLabel}
                          </button>
                          {p.payerName && (
                            <span className="sub-text">
                              Paid by {p.payerName}
                            </span>
                          )}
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
                              className="btn-icon-danger"
                              aria-label="Delete payment"
                              title="Delete payment"
                              disabled={deletingId === p.id}
                              onClick={() => handleDeletePayment(p)}
                            >
                              {deletingId === p.id ? "…" : "×"}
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

      {/* Collapsed Secondary Section: Remembered Payers */}
      <section className="card">
        <button
          type="button"
          className={`collapsible-header${
            payersOpen ? " collapsible-header-open" : ""
          }`}
          aria-expanded={payersOpen}
          onClick={() => setPayersOpen((prev) => !prev)}
        >
          <span className="collapsible-left">
            <span
              className={`collapsible-chevron${
                payersOpen ? " collapsible-chevron-open" : ""
              }`}
              aria-hidden="true"
            >
              ▸
            </span>
            <span className="card-title">
              Email Forwarding &amp; Remembered Payers
            </span>
          </span>
          <span className="collapsible-meta tabular">
            {householdPayers.length} saved payer
            {householdPayers.length === 1 ? "" : "s"}
          </span>
        </button>

        {payersOpen && (
          <div className="collapsible-body">
            {resendConfig.receivingAddress && (
              <p
                style={{
                  fontSize: "0.86rem",
                  color: "var(--ink-secondary)",
                  marginBottom: 14,
                }}
              >
                Forward PayPal or Zelle receipt emails to{" "}
                <code>{resendConfig.receivingAddress}</code>. Future emails from
                saved payers automatically pre-select the matching household for
                1-click approval.
              </p>
            )}

            {householdPayers.length === 0 ? (
              <p
                style={{
                  fontSize: "0.88rem",
                  color: "var(--ink-muted)",
                  margin: 0,
                }}
              >
                No remembered payers yet. Check &ldquo;Remember payer&rdquo; when
                approving an incoming payment email to save a mapping.
              </p>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Payer</th>
                      <th>Source</th>
                      <th>Matched Household</th>
                      <th className="text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {householdPayers.map((payer) => (
                      <tr key={payer.id}>
                        <td>
                          <strong>{payer.displayLabel}</strong>
                          {payer.payerEmailNormalized &&
                            payer.payerEmailNormalized !==
                              payer.displayLabel.toLowerCase() && (
                              <span className="sub-text">
                                {payer.payerEmailNormalized}
                              </span>
                            )}
                        </td>
                        <td>
                          {payer.source ? (
                            <span
                              className={`badge ${
                                payer.source === "paypal"
                                  ? "badge-info"
                                  : "badge-green"
                              }`}
                            >
                              {SOURCE_LABELS[payer.source]}
                            </span>
                          ) : (
                            <span className="badge badge-neutral">Any</span>
                          )}
                        </td>
                        <td>{payer.householdLabel}</td>
                        <td className="text-right">
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            disabled={!dbReady || deletingPayerId === payer.id}
                            onClick={() => handleDeletePayerAlias(payer)}
                          >
                            {deletingPayerId === payer.id ? "…" : "Remove"}
                          </button>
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

      {/* Household Monthly Statement Modal */}
      {selectedHouseholdRow && (
        <HouseholdBillingModal
          key={`${selectedHouseholdRow.householdId}-${selectedMonth}`}
          householdRow={selectedHouseholdRow}
          selectedMonth={selectedMonth}
          currentMonth={currentMonth}
          dbReady={dbReady}
          onClose={() => setSelectedHouseholdId(null)}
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
                    <label htmlFor="pay-modal-household" className="form-label">
                      Household *
                    </label>
                    <select
                      id="pay-modal-household"
                      className="select"
                      required
                      value={payHouseholdId}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setPayHouseholdId(nextId);
                        const hh = households.find(
                          (h) => String(h.id) === nextId
                        );
                        setPayPayerName(
                          hh && hh.parentNames.length === 1
                            ? hh.parentNames[0]
                            : ""
                        );
                        if (editingPaymentId === null && hh) {
                          setPaySource(
                            hh.parentNames.length === 0 ? "cash" : "zelle"
                          );
                        }
                      }}
                    >
                      <option value="">Select a household…</option>
                      {households.map((hh) => (
                        <option key={hh.id} value={String(hh.id)}>
                          {formatHouseholdOptionLabel(hh)}
                        </option>
                      ))}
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
                    <label htmlFor="pay-modal-payer" className="form-label">
                      Paid By (optional)
                    </label>
                    <input
                      id="pay-modal-payer"
                      type="text"
                      maxLength={120}
                      list="pay-modal-payer-options"
                      className="input"
                      placeholder={
                        selectedPayHousehold?.parentNames[0] || "Parent name"
                      }
                      value={payPayerName}
                      onChange={(e) => setPayPayerName(e.target.value)}
                    />
                    <datalist id="pay-modal-payer-options">
                      {(selectedPayHousehold?.parentNames ?? []).map((pn) => (
                        <option key={pn} value={pn} />
                      ))}
                    </datalist>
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
                      placeholder="e.g. December classes, sibling lump sum"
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
