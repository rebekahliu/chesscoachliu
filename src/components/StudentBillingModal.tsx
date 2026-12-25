"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  formatYearMonthLabel,
  shiftYearMonthKey,
  toYearMonthKey,
} from "@/lib/billing";
import {
  formatCurrency,
  formatDateTime,
  localDateTimeInputToIso,
  toLocalDateTimeInputValue,
} from "@/lib/format";
import {
  PAYMENT_SOURCES,
  type PaymentDto,
  type PaymentSource,
  type StudentMonthlyBalanceDto,
} from "@/lib/types";

interface Props {
  studentRow: StudentMonthlyBalanceDto;
  selectedMonth: string;
  currentMonth: string;
  dbReady: boolean;
  onClose: () => void;
  onNavigateMonth: (monthKey: string) => void;
  onDataChanged: () => void;
}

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

export default function StudentBillingModal({
  studentRow,
  selectedMonth,
  currentMonth,
  dbReady,
  onClose,
  onNavigateMonth,
  onDataChanged,
}: Props) {
  const [editingId, setEditingId] = useState<number | null>(null);
  const [amount, setAmount] = useState(() =>
    studentRow.status === "owes"
      ? Math.abs(studentRow.endingBalance).toFixed(2)
      : ""
  );
  const [source, setSource] = useState<PaymentSource>("zelle");
  const [dateTime, setDateTime] = useState(() =>
    defaultDateTimeForMonth(selectedMonth, currentMonth)
  );
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Close on Escape
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  function startEditPayment(p: PaymentDto) {
    setError(null);
    setSuccessMsg(null);
    setEditingId(p.id);
    setAmount(p.amount.toFixed(2));
    setSource(p.source);
    setDateTime(toLocalDateTimeInputValue(p.datetime));
    setNote(p.note ?? "");
  }

  function cancelEdit() {
    setEditingId(null);
    setError(null);
    setNote("");
    setAmount(
      studentRow.status === "owes"
        ? Math.abs(studentRow.endingBalance).toFixed(2)
        : ""
    );
    setSource("zelle");
    setDateTime(defaultDateTimeForMonth(selectedMonth, currentMonth));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError("Please enter a valid payment amount greater than 0.");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        studentId: studentRow.studentId,
        amount: parsedAmount,
        source,
        datetime: localDateTimeInputToIso(dateTime),
        note: note.trim() || null,
      };
      const url =
        editingId === null ? "/api/payments" : `/api/payments/${editingId}`;
      const method = editingId === null ? "POST" : "PATCH";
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

      const savedMonth = toYearMonthKey(payload.datetime);
      setEditingId(null);
      setNote("");
      setAmount("");
      setSuccessMsg(
        editingId === null
          ? savedMonth !== selectedMonth
            ? `Recorded ${formatCurrency(parsedAmount)} in ${formatYearMonthLabel(savedMonth)}.`
            : `Recorded ${formatCurrency(parsedAmount)} payment.`
          : "Payment updated."
      );
      onDataChanged();
    } catch {
      setError("Network error while saving payment.");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(p: PaymentDto) {
    const confirmed = window.confirm(
      `Delete ${formatCurrency(p.amount)} payment from ${studentRow.studentName}?`
    );
    if (!confirmed) return;

    setDeletingId(p.id);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await fetch(`/api/payments/${p.id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Failed to delete payment.");
        return;
      }
      if (editingId === p.id) cancelEdit();
      setSuccessMsg("Payment deleted.");
      onDataChanged();
    } catch {
      setError("Network error while deleting payment.");
    } finally {
      setDeletingId(null);
    }
  }

  const monthLabel = formatYearMonthLabel(selectedMonth);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="billing-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-panel modal-panel-wide">
        <div className="modal-header">
          <div className="modal-header-stack">
            <h2 id="billing-modal-title" className="modal-title">
              {studentRow.studentName}
            </h2>
            <div className="modal-header-actions">
              <div className="month-switcher" style={{ height: 32 }}>
                <button
                  type="button"
                  className="month-switcher-btn"
                  style={{ width: 28 }}
                  aria-label="Previous month"
                  onClick={() =>
                    onNavigateMonth(shiftYearMonthKey(selectedMonth, -1))
                  }
                >
                  ‹
                </button>
                <span
                  style={{
                    padding: "0 10px",
                    fontSize: "0.82rem",
                    fontWeight: 600,
                    color: "var(--ink-primary)",
                    borderLeft: "1px solid var(--border-subtle)",
                    borderRight: "1px solid var(--border-subtle)",
                    lineHeight: "30px",
                  }}
                >
                  {monthLabel}
                </span>
                <button
                  type="button"
                  className="month-switcher-btn"
                  style={{ width: 28 }}
                  aria-label="Next month"
                  onClick={() =>
                    onNavigateMonth(shiftYearMonthKey(selectedMonth, 1))
                  }
                >
                  ›
                </button>
              </div>
              <Link
                href={`/students/${studentRow.studentId}`}
                className="btn btn-secondary btn-sm"
              >
                Full Profile →
              </Link>
            </div>
          </div>

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onClose}
            aria-label="Close statement"
          >
            ✕ Close
          </button>
        </div>

        <div className="modal-body">
          {error && (
            <div className="banner banner-err" role="alert" style={{ marginBottom: 14 }}>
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

          {successMsg && (
            <div className="banner banner-ok" role="status" style={{ marginBottom: 14 }}>
              <span>{successMsg}</span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setSuccessMsg(null)}
              >
                Dismiss
              </button>
            </div>
          )}

          <div className="balance-equation-grid">
            <div className="balance-eq-card">
              <div className="balance-eq-label">Prior Carryover</div>
              <div
                className={`balance-eq-value ${
                  studentRow.priorBalance < 0
                    ? "balance-owes"
                    : studentRow.priorBalance > 0
                      ? "balance-overpaid"
                      : "balance-settled"
                }`}
              >
                {studentRow.priorBalance > 0
                  ? `+${formatCurrency(studentRow.priorBalance)}`
                  : studentRow.priorBalance < 0
                    ? `-${formatCurrency(Math.abs(studentRow.priorBalance))}`
                    : formatCurrency(0)}
              </div>
              <div className="balance-eq-sub">
                {studentRow.priorBalance > 0
                  ? "Credit carried in"
                  : studentRow.priorBalance < 0
                    ? "Unpaid carried in"
                    : "No prior balance"}
              </div>
            </div>

            <div className="balance-eq-card">
              <div className="balance-eq-label">Month Charges</div>
              <div className="balance-eq-value">
                {studentRow.monthCharged > 0
                  ? `-${formatCurrency(studentRow.monthCharged)}`
                  : formatCurrency(0)}
              </div>
              <div className="balance-eq-sub tabular">
                {studentRow.monthSessionCount} class
                {studentRow.monthSessionCount === 1 ? "" : "es"} taken
              </div>
            </div>

            <div className="balance-eq-card">
              <div className="balance-eq-label">Month Paid</div>
              <div className="balance-eq-value balance-overpaid">
                {studentRow.monthPaid > 0
                  ? `+${formatCurrency(studentRow.monthPaid)}`
                  : formatCurrency(0)}
              </div>
              <div className="balance-eq-sub tabular">
                {studentRow.payments.length} payment
                {studentRow.payments.length === 1 ? "" : "s"}
              </div>
            </div>

            <div className="balance-eq-card balance-eq-card-end">
              <div className="balance-eq-label">End of Month</div>
              <div
                className={`balance-eq-value ${
                  studentRow.status === "owes"
                    ? "balance-owes"
                    : studentRow.status === "overpaid"
                      ? "balance-overpaid"
                      : "balance-settled"
                }`}
              >
                {studentRow.status === "owes"
                  ? formatCurrency(Math.abs(studentRow.endingBalance))
                  : studentRow.status === "overpaid"
                    ? formatCurrency(studentRow.endingBalance)
                    : "$0.00"}
              </div>
              <div className="balance-eq-sub">
                {studentRow.status === "owes"
                  ? "Owes"
                  : studentRow.status === "overpaid"
                    ? "Overpaid (credit)"
                    : "Settled"}
              </div>
            </div>
          </div>

          {/* Classes Taken This Month */}
          <div className="statement-section">
            <div className="statement-section-header">
              <h3 className="statement-section-title">
                Classes Taken in {monthLabel}
              </h3>
              <span className="card-subtitle tabular">
                {studentRow.sessions.length} session
                {studentRow.sessions.length === 1 ? "" : "s"}
              </span>
            </div>
            {studentRow.sessions.length === 0 ? (
              <div style={{ padding: "18px 16px", fontSize: "0.86rem", color: "var(--ink-muted)" }}>
                No classes recorded for {studentRow.studentName} in {monthLabel}.
              </div>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Date / Time</th>
                      <th>Class</th>
                      <th>Group Size</th>
                      <th className="text-right">Rate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {studentRow.sessions.map((s) => (
                      <tr key={s.sessionId}>
                        <td className="tabular">{formatDateTime(s.datetime)}</td>
                        <td>
                          <strong>{s.className ?? "Deleted class"}</strong>
                          {s.effectiveDuration && (
                            <span className="sub-text tabular">
                              {s.effectiveDuration} min
                              {s.isCustomDuration &&
                              s.effectiveDuration !== s.classDuration
                                ? " (custom)"
                                : ""}
                              {s.classLocation ? ` · ${s.classLocation}` : ""}
                            </span>
                          )}
                        </td>
                        <td className="tabular">
                          {s.attendeeCount} student
                          {s.attendeeCount === 1 ? "" : "s"}
                        </td>
                        <td className="text-right tabular">
                          <strong>{formatCurrency(s.rate)}</strong>
                          {s.isCustomRate && (
                            <span className="sub-text">
                              <span className="badge badge-brass badge-compact">
                                custom
                              </span>
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={3}>Total Charges</td>
                      <td className="text-right tabular">
                        {formatCurrency(studentRow.monthCharged)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>

          {/* Payments Made This Month */}
          <div className="statement-section">
            <div className="statement-section-header">
              <h3 className="statement-section-title">
                Payments Made in {monthLabel}
              </h3>
              <span className="card-subtitle tabular">
                {studentRow.payments.length} payment
                {studentRow.payments.length === 1 ? "" : "s"}
              </span>
            </div>
            {studentRow.payments.length === 0 ? (
              <div style={{ padding: "18px 16px", fontSize: "0.86rem", color: "var(--ink-muted)" }}>
                No payments recorded for {studentRow.studentName} in {monthLabel}.
              </div>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Date / Time</th>
                      <th>Source</th>
                      <th>Note</th>
                      <th className="text-right">Amount</th>
                      <th className="text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {studentRow.payments.map((p) => (
                      <tr key={p.id}>
                        <td className="tabular">{formatDateTime(p.datetime)}</td>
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
                              onClick={() => startEditPayment(p)}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              disabled={deletingId === p.id}
                              onClick={() => handleDelete(p)}
                            >
                              {deletingId === p.id ? "…" : "Delete"}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={3}>Total Paid</td>
                      <td className="text-right tabular">
                        {formatCurrency(studentRow.monthPaid)}
                      </td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>

          {/* Quick Record / Edit Payment Form */}
          <div className="statement-section" style={{ marginBottom: 0 }}>
            <div className="statement-section-header">
              <h3 className="statement-section-title">
                {editingId === null
                  ? `Record Payment for ${studentRow.studentName}`
                  : "Edit Payment"}
              </h3>
              {editingId !== null && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={cancelEdit}
                >
                  Cancel Edit
                </button>
              )}
            </div>
            <form onSubmit={handleSubmit} style={{ padding: 14 }}>
              <div className="form-grid">
                <div className="form-field">
                  <label htmlFor="modal-pay-amount" className="form-label">
                    Amount ($) *
                  </label>
                  <input
                    id="modal-pay-amount"
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    className="input tabular"
                    placeholder="100.00"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                  />
                </div>

                <div className="form-field">
                  <label htmlFor="modal-pay-source" className="form-label">
                    Source *
                  </label>
                  <select
                    id="modal-pay-source"
                    className="select"
                    value={source}
                    onChange={(e) => setSource(e.target.value as PaymentSource)}
                  >
                    {PAYMENT_SOURCES.map((src) => (
                      <option key={src} value={src}>
                        {SOURCE_LABELS[src]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="form-field">
                  <label htmlFor="modal-pay-dt" className="form-label">
                    Date &amp; Time *
                  </label>
                  <input
                    id="modal-pay-dt"
                    type="datetime-local"
                    required
                    className="input tabular"
                    value={dateTime}
                    onChange={(e) => setDateTime(e.target.value)}
                  />
                </div>

                <div className="form-field">
                  <label htmlFor="modal-pay-note" className="form-label">
                    Note (optional)
                  </label>
                  <input
                    id="modal-pay-note"
                    type="text"
                    maxLength={240}
                    className="input"
                    placeholder="e.g. Paid via Venmo/memo"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                </div>
              </div>

              <div className="form-actions" style={{ marginTop: 12 }}>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={!dbReady || saving}
                >
                  {saving
                    ? "Saving…"
                    : editingId === null
                      ? "Record Payment"
                      : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
