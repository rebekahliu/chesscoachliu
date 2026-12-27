"use client";

import { useMemo, useState } from "react";
import { formatCurrency, formatDateTime } from "@/lib/format";
import {
  isoToPacificDateTimeInput,
  pacificLocalInputToIso,
} from "@/lib/pacific-time";
import {
  INCOMING_PAYMENT_SOURCES,
  type HouseholdOptionDto,
  type IncomingPaymentDto,
  type IncomingPaymentSource,
  type ResendConfigStatusDto,
  type StudentOptionItem,
} from "@/lib/types";

interface Props {
  items: IncomingPaymentDto[];
  households: HouseholdOptionDto[];
  students: StudentOptionItem[];
  resendConfig: ResendConfigStatusDto;
  dbReady: boolean;
  syncing: boolean;
  syncMessage: { kind: "ok" | "err"; text: string } | null;
  onSync: () => void;
  onDismissSyncMessage: () => void;
  onDataChanged: () => void;
}

const SOURCE_LABELS: Record<IncomingPaymentSource, string> = {
  paypal: "PayPal",
  zelle: "Zelle",
};

function matchReasonLabel(reason: string | null): string | null {
  switch (reason) {
    case "remembered_email":
      return "Remembered email";
    case "remembered_name":
      return "Remembered payer";
    case "parent_name_match":
      return "Matched household name";
    case "students_in_memo":
      return "Matched from memo";
    case "name_in_memo":
      return "Matched from memo";
    case "last_name_match":
      return "Matched household surname";
    default:
      return null;
  }
}

function formatHouseholdOptionLabel(h: HouseholdOptionDto): string {
  if (h.parentNames.length === 0 || h.students.length === 0) return h.label;
  return `${h.label} (${h.students.map((s) => s.name).join(", ")})`;
}

function defaultDateTimeInput(item: IncomingPaymentDto): string {
  return isoToPacificDateTimeInput(item.paymentDatetime ?? item.emailReceivedAt);
}

function PendingPaymentRow({
  item,
  households,
  studentNameById,
  dbReady,
  onDataChanged,
}: {
  item: IncomingPaymentDto;
  households: HouseholdOptionDto[];
  studentNameById: Map<number, string>;
  dbReady: boolean;
  onDataChanged: () => void;
}) {
  const isPartial =
    item.parseStatus === "partial" || item.amount === null || !item.parsedSource;

  const [selectedHouseholdId, setSelectedHouseholdId] = useState<string>(
    item.suggestedHouseholdId !== null ? String(item.suggestedHouseholdId) : ""
  );
  const [rememberPayer, setRememberPayer] = useState(
    Boolean(item.payerName || item.payerEmail)
  );
  const [source, setSource] = useState<IncomingPaymentSource>(
    item.parsedSource ?? "zelle"
  );
  const [dateTimeInput, setDateTimeInput] = useState(() =>
    defaultDateTimeInput(item)
  );
  const [amount, setAmount] = useState(
    item.amount !== null ? item.amount.toFixed(2) : ""
  );
  const [payerName, setPayerName] = useState(item.payerName ?? "");
  const [note, setNote] = useState(item.memo ?? "");

  const [editOpen, setEditOpen] = useState(isPartial);
  const [emailOpen, setEmailOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [ignoring, setIgnoring] = useState(false);
  const [rowError, setRowError] = useState<string | null>(null);

  const matchBadge = matchReasonLabel(item.matchReason);

  const matchedStudentNames = useMemo(() => {
    return item.matchedStudentIds
      .map((id) => studentNameById.get(id))
      .filter((n): n is string => Boolean(n));
  }, [item.matchedStudentIds, studentNameById]);

  async function handleApprove() {
    setRowError(null);
    const householdIdNum = Number(selectedHouseholdId);
    const amountNum = Number(amount);
    if (!Number.isInteger(householdIdNum) || householdIdNum <= 0) {
      setRowError("Select a household before approving.");
      return;
    }
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      setEditOpen(true);
      setRowError("Enter a valid payment amount greater than 0.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch(`/api/incoming-payments/${item.id}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          householdId: householdIdNum,
          payerName: payerName.trim() || null,
          source,
          amount: amountNum,
          datetime: pacificLocalInputToIso(dateTimeInput),
          note: note.trim() || null,
          rememberPayer,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRowError(data.error ?? "Failed to approve payment.");
        return;
      }
      onDataChanged();
    } catch {
      setRowError("Network error while approving payment.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleIgnore() {
    const confirmed = window.confirm(
      `Ignore this ${
        item.amount !== null ? formatCurrency(item.amount) + " " : ""
      }incoming email${item.payerName ? ` from ${item.payerName}` : ""}? It will not be recorded.`
    );
    if (!confirmed) return;
    setRowError(null);
    setIgnoring(true);
    try {
      const res = await fetch(`/api/incoming-payments/${item.id}/ignore`, {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRowError(data.error ?? "Failed to ignore email.");
        return;
      }
      onDataChanged();
    } catch {
      setRowError("Network error while ignoring email.");
    } finally {
      setIgnoring(false);
    }
  }

  return (
    <div className="pending-payment-item">
      <div className="pending-payment-top">
        <div className="pending-payment-meta">
          <span
            className={`badge ${
              item.parsedSource === "paypal"
                ? "badge-info"
                : item.parsedSource === "zelle"
                  ? "badge-green"
                  : "badge-brass"
            }`}
          >
            {item.parsedSource ? SOURCE_LABELS[item.parsedSource] : "Needs Review"}
          </span>

          <strong className="pending-payment-amount tabular">
            {item.amount !== null ? formatCurrency(item.amount) : "Amount ?"}
          </strong>

          <span className="pending-payment-payer">
            {item.payerName || item.payerEmail || item.rawFrom || "Unknown payer"}
            {item.payerName && item.payerEmail ? (
              <span className="sub-text-inline"> ({item.payerEmail})</span>
            ) : null}
          </span>

          <span className="pending-payment-date tabular">
            {formatDateTime(item.paymentDatetime ?? item.emailReceivedAt)}
          </span>

          {item.transactionRef && (
            <span className="badge badge-neutral badge-compact mono">
              Ref {item.transactionRef}
            </span>
          )}

          {matchBadge && (
            <span className="badge badge-green badge-compact">
              {matchBadge}
            </span>
          )}
        </div>

        <div className="pending-payment-utility-btns">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setEmailOpen((prev) => !prev)}
          >
            {emailOpen ? "Hide Email" : "View Email"}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setEditOpen((prev) => !prev)}
          >
            {editOpen ? "Simple View" : "Edit Details"}
          </button>
          <button
            type="button"
            className="btn btn-danger btn-sm"
            disabled={!dbReady || ignoring || submitting}
            onClick={handleIgnore}
          >
            {ignoring ? "…" : "Ignore"}
          </button>
        </div>
      </div>

      {item.memo && (
        <div className="pending-payment-memo">
          <span className="pending-memo-label">Memo:</span> {item.memo}
        </div>
      )}

      {item.suggestedHouseholdId === null && matchedStudentNames.length > 0 && (
        <div className="pending-sibling-hint">
          <span>
            Memo mentions{" "}
            <strong>{matchedStudentNames.join(" & ")}</strong>, but no household
            is linked yet. Assign a household from their student profile or pick
            one below.
          </span>
        </div>
      )}

      {item.parseStatus === "outgoing_warning" && (
        <div className="pending-warning-line">
          Warning: This email looks like an outgoing payment you sent. Verify
          before approving, or click Ignore.
        </div>
      )}

      {isPartial && (
        <div className="pending-warning-line">
          Could not parse every field automatically — please verify source,
          amount, and date below before approving.
        </div>
      )}

      {item.possibleDuplicate && (
        <div className="pending-warning-line">
          Possible duplicate: {formatCurrency(item.possibleDuplicate.amount)}{" "}
          {item.possibleDuplicate.source} payment already recorded for{" "}
          <strong>{item.possibleDuplicate.householdLabel}</strong>
          {item.possibleDuplicate.payerName
            ? ` (${item.possibleDuplicate.payerName})`
            : ""}{" "}
          on {formatDateTime(item.possibleDuplicate.datetime)}.
        </div>
      )}

      {rowError && (
        <div
          className="banner banner-err"
          role="alert"
          style={{ margin: "8px 0 0" }}
        >
          <span>{rowError}</span>
        </div>
      )}

      {!editOpen ? (
        <div className="pending-payment-controls">
          <div className="pending-student-select-wrap">
            <label htmlFor={`pending-hh-${item.id}`} className="sr-only">
              Household
            </label>
            <select
              id={`pending-hh-${item.id}`}
              className="select"
              value={selectedHouseholdId}
              onChange={(e) => setSelectedHouseholdId(e.target.value)}
            >
              <option value="">Select household…</option>
              {households.map((hh) => (
                <option key={hh.id} value={String(hh.id)}>
                  {formatHouseholdOptionLabel(hh)}
                </option>
              ))}
            </select>
          </div>

          {(item.payerName || item.payerEmail) && (
            <label className="pending-remember-check">
              <input
                type="checkbox"
                checked={rememberPayer}
                onChange={(e) => setRememberPayer(e.target.checked)}
              />
              <span>Remember payer</span>
            </label>
          )}

          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={!dbReady || submitting || ignoring || !selectedHouseholdId}
            onClick={handleApprove}
          >
            {submitting ? "Approving…" : "Approve"}
          </button>
        </div>
      ) : (
        <div className="pending-edit-panel">
          <div className="form-grid" style={{ marginBottom: 12 }}>
            <div className="form-field" style={{ gridColumn: "1 / -1" }}>
              <label htmlFor={`edit-hh-${item.id}`} className="form-label">
                Household *
              </label>
              <select
                id={`edit-hh-${item.id}`}
                className="select"
                value={selectedHouseholdId}
                onChange={(e) => setSelectedHouseholdId(e.target.value)}
              >
                <option value="">Select household…</option>
                {households.map((hh) => (
                  <option key={hh.id} value={String(hh.id)}>
                    {formatHouseholdOptionLabel(hh)}
                  </option>
                ))}
              </select>
            </div>

            <div className="form-field">
              <label htmlFor={`edit-source-${item.id}`} className="form-label">
                Source *
              </label>
              <select
                id={`edit-source-${item.id}`}
                className="select"
                value={source}
                onChange={(e) =>
                  setSource(e.target.value as IncomingPaymentSource)
                }
              >
                {INCOMING_PAYMENT_SOURCES.map((src) => (
                  <option key={src} value={src}>
                    {SOURCE_LABELS[src]}
                  </option>
                ))}
              </select>
            </div>

            <div className="form-field">
              <label htmlFor={`edit-amt-${item.id}`} className="form-label">
                Amount ($) *
              </label>
              <input
                id={`edit-amt-${item.id}`}
                type="number"
                step="0.01"
                min="0.01"
                className="input tabular"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </div>

            <div className="form-field">
              <label htmlFor={`edit-dt-${item.id}`} className="form-label">
                Date &amp; Time (PT) *
              </label>
              <input
                id={`edit-dt-${item.id}`}
                type="datetime-local"
                className="input tabular"
                value={dateTimeInput}
                onChange={(e) => setDateTimeInput(e.target.value)}
              />
            </div>

            <div className="form-field">
              <label htmlFor={`edit-payer-${item.id}`} className="form-label">
                Paid By (optional)
              </label>
              <input
                id={`edit-payer-${item.id}`}
                type="text"
                maxLength={120}
                className="input"
                placeholder="Parent name"
                value={payerName}
                onChange={(e) => setPayerName(e.target.value)}
              />
            </div>

            <div className="form-field" style={{ gridColumn: "1 / -1" }}>
              <label htmlFor={`edit-note-${item.id}`} className="form-label">
                Note (optional)
              </label>
              <input
                id={`edit-note-${item.id}`}
                type="text"
                maxLength={240}
                className="input"
                placeholder="Memo / note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            {(item.payerName || item.payerEmail) && (
              <label className="pending-remember-check">
                <input
                  type="checkbox"
                  checked={rememberPayer}
                  onChange={(e) => setRememberPayer(e.target.checked)}
                />
                <span>Remember payer</span>
              </label>
            )}
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!dbReady || submitting || ignoring || !selectedHouseholdId}
              onClick={handleApprove}
            >
              {submitting ? "Approving…" : "Approve Payment"}
            </button>
          </div>
        </div>
      )}

      {emailOpen && (
        <div className="pending-email-preview">
          <div className="pending-email-meta">
            <div>
              <strong>Subject:</strong> {item.rawSubject || "—"}
            </div>
            <div>
              <strong>From:</strong> {item.rawFrom || "—"}
            </div>
            {item.rawTo && (
              <div>
                <strong>To:</strong> {item.rawTo}
              </div>
            )}
          </div>
          <pre className="pending-email-body">
            {item.rawText || "(No text body available)"}
          </pre>
        </div>
      )}
    </div>
  );
}

export default function PendingPaymentsPanel({
  items,
  households,
  students,
  resendConfig,
  dbReady,
  syncing,
  syncMessage,
  onSync,
  onDismissSyncMessage,
  onDataChanged,
}: Props) {
  const studentNameById = useMemo(() => {
    const map = new Map<number, string>();
    for (const s of students) map.set(s.id, s.name);
    return map;
  }, [students]);

  if (items.length === 0 && !syncMessage) {
    return null;
  }

  return (
    <section className="card pending-payments-card">
      <div className="card-header">
        <div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            <h2 className="card-title">Pending Incoming Payments</h2>
            {items.length > 0 && (
              <span className="badge badge-brass tabular">
                {items.length} to review
              </span>
            )}
          </div>
          <p className="card-subtitle">
            {resendConfig.receivingAddress
              ? `Forward PayPal & Zelle receipts to ${resendConfig.receivingAddress}. Nothing affects balances until you approve.`
              : "Forwarded PayPal & Zelle receipts wait here for 1-click approval before affecting balances."}
          </p>
        </div>

        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={!dbReady || !resendConfig.configured || syncing}
          onClick={onSync}
        >
          {syncing ? "Syncing…" : "Sync from Resend"}
        </button>
      </div>

      {syncMessage && (
        <div
          className={`banner ${
            syncMessage.kind === "ok" ? "banner-ok" : "banner-err"
          }`}
          role={syncMessage.kind === "ok" ? "status" : "alert"}
          style={{ margin: "12px 20px 0" }}
        >
          <span>{syncMessage.text}</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onDismissSyncMessage}
          >
            Dismiss
          </button>
        </div>
      )}

      {items.length > 0 && (
        <div className="pending-payments-list">
          {items.map((item) => (
            <PendingPaymentRow
              key={`${item.id}-${item.suggestedHouseholdId ?? "none"}`}
              item={item}
              households={households}
              studentNameById={studentNameById}
              dbReady={dbReady}
              onDataChanged={onDataChanged}
            />
          ))}
        </div>
      )}
    </section>
  );
}
