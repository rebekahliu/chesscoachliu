"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import DbBanner from "@/components/DbBanner";
import {
  formatCurrency,
  formatDateTime,
  localDateTimeInputToIso,
  toLocalDateTimeInputValue,
} from "@/lib/format";
import {
  PAYMENT_SOURCES,
  type DatabaseStatus,
  type PaymentDto,
  type PaymentSource,
  type PaymentSummaryDto,
  type RefItem,
} from "@/lib/types";

interface Props {
  dbStatus: DatabaseStatus;
  initialPayments: PaymentDto[];
  students: RefItem[];
  summary: PaymentSummaryDto;
}

const SOURCE_LABELS: Record<PaymentSource, string> = {
  paypal: "PayPal",
  zelle: "Zelle",
  cash: "Cash",
};

export default function PaymentsClient({
  dbStatus,
  initialPayments,
  students,
  summary,
}: Props) {
  const router = useRouter();
  const dbReady = dbStatus.status === "connected";

  const [editingId, setEditingId] = useState<number | null>(null);
  const [studentId, setStudentId] = useState<string>(
    students[0] ? String(students[0].id) : ""
  );
  const [amount, setAmount] = useState("");
  const [source, setSource] = useState<PaymentSource>("zelle");
  const [dateTime, setDateTime] = useState(() => toLocalDateTimeInputValue());

  const [filterStudentId, setFilterStudentId] = useState("all");
  const [filterSource, setFilterSource] = useState("all");
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const filteredPayments = useMemo(() => {
    return initialPayments.filter((p) => {
      if (
        filterStudentId !== "all" &&
        p.studentId !== Number(filterStudentId)
      ) {
        return false;
      }
      if (filterSource !== "all" && p.source !== filterSource) {
        return false;
      }
      return true;
    });
  }, [initialPayments, filterStudentId, filterSource]);

  const filteredTotal = useMemo(
    () => filteredPayments.reduce((sum, p) => sum + p.amount, 0),
    [filteredPayments]
  );

  function startEdit(p: PaymentDto) {
    setError(null);
    setEditingId(p.id);
    setStudentId(String(p.studentId));
    setAmount(p.amount.toFixed(2));
    setSource(p.source);
    setDateTime(toLocalDateTimeInputValue(p.datetime));
  }

  function resetForm() {
    setError(null);
    setEditingId(null);
    setStudentId(students[0] ? String(students[0].id) : "");
    setAmount("");
    setSource("zelle");
    setDateTime(toLocalDateTimeInputValue());
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!studentId) {
      setError("Please select a student first.");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        studentId: Number(studentId),
        amount: Number(amount),
        source,
        datetime: localDateTimeInputToIso(dateTime),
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
      resetForm();
      router.refresh();
    } catch {
      setError("Network error while saving payment.");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(p: PaymentDto) {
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
      if (editingId === p.id) resetForm();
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
            Track tuition and session payments across PayPal, Zelle, and cash.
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

      <section className="kpi-grid" style={{ marginBottom: 0 }}>
        <div className="kpi-card">
          <div className="kpi-label">Total Revenue</div>
          <div className="kpi-value">{formatCurrency(summary.totalPaid)}</div>
          <div className="kpi-meta tabular">
            {initialPayments.length} payment
            {initialPayments.length === 1 ? "" : "s"}
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">This Month</div>
          <div className="kpi-value">
            {formatCurrency(summary.paidThisMonth)}
          </div>
          <div className="kpi-meta">Current calendar month</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">PayPal</div>
          <div className="kpi-value">
            {formatCurrency(summary.bySource.paypal)}
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Zelle</div>
          <div className="kpi-value">
            {formatCurrency(summary.bySource.zelle)}
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Cash</div>
          <div className="kpi-value">
            {formatCurrency(summary.bySource.cash)}
          </div>
        </div>
      </section>

      <section className="card card-padded">
        <h2 className="card-title" style={{ marginBottom: 14 }}>
          {editingId === null ? "Record Payment" : "Edit Payment"}
        </h2>
        <form onSubmit={handleSubmit}>
          <div className="form-grid">
            <div className="form-field">
              <label htmlFor="pay-student" className="form-label">
                Student *
              </label>
              <select
                id="pay-student"
                className="select"
                required
                value={studentId}
                onChange={(e) => setStudentId(e.target.value)}
              >
                <option value="">Select a student…</option>
                {students.map((st) => (
                  <option key={st.id} value={String(st.id)}>
                    {st.name}
                  </option>
                ))}
              </select>
              {students.length === 0 && (
                <span className="form-hint">
                  <Link
                    href="/"
                    style={{ color: "var(--accent)", textDecoration: "underline" }}
                  >
                    Add a student first
                  </Link>{" "}
                  before recording payments.
                </span>
              )}
            </div>

            <div className="form-field">
              <label htmlFor="pay-amount" className="form-label">
                Amount ($) *
              </label>
              <input
                id="pay-amount"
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
              <label htmlFor="pay-source" className="form-label">
                Source *
              </label>
              <select
                id="pay-source"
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
              <label htmlFor="pay-datetime" className="form-label">
                Date & Time *
              </label>
              <input
                id="pay-datetime"
                type="datetime-local"
                className="input tabular"
                required
                value={dateTime}
                onChange={(e) => setDateTime(e.target.value)}
              />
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
              disabled={!dbReady || saving || students.length === 0}
            >
              {saving
                ? "Saving…"
                : editingId === null
                  ? "Record Payment"
                  : "Save Changes"}
            </button>
          </div>
        </form>
      </section>

      <div className="toolbar" style={{ marginBottom: 0 }}>
        <div style={{ minWidth: 200 }}>
          <label htmlFor="filter-pay-student" className="sr-only">
            Filter by student
          </label>
          <select
            id="filter-pay-student"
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
        <div style={{ minWidth: 160 }}>
          <label htmlFor="filter-pay-source" className="sr-only">
            Filter by source
          </label>
          <select
            id="filter-pay-source"
            className="select"
            value={filterSource}
            onChange={(e) => setFilterSource(e.target.value)}
          >
            <option value="all">All sources</option>
            {PAYMENT_SOURCES.map((src) => (
              <option key={src} value={src}>
                {SOURCE_LABELS[src]}
              </option>
            ))}
          </select>
        </div>
        <div
          className="tabular"
          style={{
            marginLeft: "auto",
            fontSize: "0.88rem",
            color: "var(--ink-secondary)",
          }}
        >
          Filtered total:{" "}
          <strong style={{ color: "var(--ink-primary)" }}>
            {formatCurrency(filteredTotal)}
          </strong>
        </div>
      </div>

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Payment Ledger</h2>
          <span className="card-subtitle tabular">
            {filteredPayments.length} record
            {filteredPayments.length === 1 ? "" : "s"}
          </span>
        </div>
        {filteredPayments.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-title">No payments recorded</div>
            <p className="empty-state-desc" style={{ marginBottom: 0 }}>
              Use the form above to record payments from PayPal, Zelle, or cash.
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
                  <th className="text-right">Amount</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredPayments.map((p) => (
                  <tr key={p.id}>
                    <td className="tabular">{formatDateTime(p.datetime)}</td>
                    <td>
                      <Link
                        href={`/students/${p.studentId}`}
                        className="student-link"
                      >
                        {p.studentName}
                      </Link>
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
                    <td className="text-right tabular">
                      <strong>{formatCurrency(p.amount)}</strong>
                    </td>
                    <td>
                      <div className="table-actions">
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => startEdit(p)}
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
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
