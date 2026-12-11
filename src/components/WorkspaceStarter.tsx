"use client";

import { useState, type FormEvent } from "react";
import {
  ITEM_CATEGORIES,
  type HealthPayload,
  type ItemCategory,
  type ItemDTO,
} from "@/lib/types";
import styles from "./WorkspaceStarter.module.css";

interface WorkspaceStarterProps {
  initialHealth: HealthPayload;
  initialItems: ItemDTO[];
}

type FilterMode = "all" | "open" | "done";

function formatUtcDate(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}

function getStatusPresentation(health: HealthPayload) {
  switch (health.database.status) {
    case "connected":
      return {
        label: "Connected",
        className: styles.statusConnected,
      };
    case "needs_migration":
      return {
        label: "Migration needed",
        className: styles.statusWarning,
      };
    case "unconfigured":
      return {
        label: "Database not configured",
        className: styles.statusWarning,
      };
    default:
      return {
        label: "Connection error",
        className: styles.statusError,
      };
  }
}

export default function WorkspaceStarter({
  initialHealth,
  initialItems,
}: WorkspaceStarterProps) {
  const [health, setHealth] = useState<HealthPayload>(initialHealth);
  const [items, setItems] = useState<ItemDTO[]>(initialItems);
  const [filter, setFilter] = useState<FilterMode>("all");
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<ItemCategory>("general");
  const [isCheckingHealth, setIsCheckingHealth] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pendingIds, setPendingIds] = useState<number[]>([]);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const statusInfo = getStatusPresentation(health);
  const isConnected = health.database.status === "connected";

  const openCount = items.filter((item) => !item.completed).length;
  const doneCount = items.length - openCount;
  const filteredItems = items.filter((item) => {
    if (filter === "open") return !item.completed;
    if (filter === "done") return item.completed;
    return true;
  });

  async function handleRecheck() {
    setIsCheckingHealth(true);
    setErrorBanner(null);

    try {
      const healthRes = await fetch("/api/health", { cache: "no-store" });
      if (!healthRes.ok) {
        throw new Error("Health endpoint failed to respond.");
      }
      const nextHealth = (await healthRes.json()) as HealthPayload;
      setHealth(nextHealth);

      if (nextHealth.database.status === "connected") {
        const itemsRes = await fetch("/api/items", { cache: "no-store" });
        if (itemsRes.ok) {
          const data = (await itemsRes.json()) as { items: ItemDTO[] };
          setItems(data.items);
        }
      } else {
        setItems([]);
      }
    } catch (err) {
      setErrorBanner(
        err instanceof Error
          ? err.message
          : "Could not refresh connection status."
      );
    } finally {
      setIsCheckingHealth(false);
    }
  }

  async function handleCreateItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      setErrorBanner("Enter a title before adding a record.");
      return;
    }

    setIsSubmitting(true);
    setErrorBanner(null);

    try {
      const res = await fetch("/api/items", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: trimmed, category }),
      });

      const data = (await res.json()) as { item?: ItemDTO; error?: string };
      if (!res.ok || !data.item) {
        throw new Error(data.error ?? "Failed to create record.");
      }

      setItems((prev) => [data.item!, ...prev]);
      setTitle("");
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : "Failed to create record."
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleToggleItem(item: ItemDTO) {
    setPendingIds((prev) => [...prev, item.id]);
    setErrorBanner(null);

    try {
      const res = await fetch(`/api/items/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ completed: !item.completed }),
      });

      const data = (await res.json()) as { item?: ItemDTO; error?: string };
      if (!res.ok || !data.item) {
        throw new Error(data.error ?? "Failed to update record.");
      }

      setItems((prev) =>
        prev.map((row) => (row.id === item.id ? data.item! : row))
      );
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : "Failed to update record."
      );
    } finally {
      setPendingIds((prev) => prev.filter((id) => id !== item.id));
    }
  }

  async function handleDeleteItem(id: number) {
    setPendingIds((prev) => [...prev, id]);
    setErrorBanner(null);

    try {
      const res = await fetch(`/api/items/${id}`, {
        method: "DELETE",
      });

      const data = (await res.json()) as {
        deletedId?: number;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? "Failed to delete record.");
      }

      setItems((prev) => prev.filter((row) => row.id !== id));
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : "Failed to delete record."
      );
    } finally {
      setPendingIds((prev) => prev.filter((pendingId) => pendingId !== id));
    }
  }

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <div className={styles.brandGroup}>
            <svg
              className={styles.brandMark}
              viewBox="0 0 32 32"
              fill="none"
              aria-hidden="true"
            >
              <rect width="32" height="32" rx="7" fill="#265341" />
              <rect x="6" y="6" width="9.5" height="9.5" rx="1.5" fill="#F9F7F2" />
              <rect
                x="16.5"
                y="16.5"
                width="9.5"
                height="9.5"
                rx="1.5"
                fill="#F9F7F2"
              />
              <rect
                x="16.5"
                y="6"
                width="9.5"
                height="9.5"
                rx="1.5"
                fill="#F9F7F2"
                fillOpacity="0.28"
              />
              <rect
                x="6"
                y="16.5"
                width="9.5"
                height="9.5"
                rx="1.5"
                fill="#F9F7F2"
                fillOpacity="0.28"
              />
            </svg>
            <span className={styles.brandName}>chesscoachliu</span>
            <span className={styles.brandDivider} aria-hidden="true">
              /
            </span>
            <span className={styles.stackLabel}>Next.js · Drizzle · Neon</span>
          </div>

          <div className={styles.statusControls}>
            <span
              id="db-status-badge"
              className={`${styles.statusBadge} ${statusInfo.className}`}
              role="status"
            >
              <span className={styles.statusDot} aria-hidden="true" />
              <span>{statusInfo.label}</span>
              {health.database.latencyMs !== undefined && (
                <span className={styles.statusMeta}>
                  {health.database.latencyMs}ms
                </span>
              )}
            </span>

            <button
              id="refresh-health-button"
              type="button"
              className={styles.ghostButton}
              onClick={handleRecheck}
              disabled={isCheckingHealth}
            >
              {isCheckingHealth ? "Checking..." : "Re-check"}
            </button>
          </div>
        </div>
      </header>

      <main className={styles.main}>
        <section className={styles.hero} aria-labelledby="hero-heading">
          <h1 id="hero-heading" className={styles.title}>
            Full-stack foundation, wired and ready.
          </h1>
          <p className={styles.subtitle}>
            Next.js App Router, Drizzle ORM migrations, and PostgreSQL ready for
            Vercel + Neon deployment — build your application features directly
            on top of this scaffold.
          </p>
        </section>

        <section className={styles.sheet} aria-labelledby="scratchpad-heading">
          <div className={styles.sheetHeader}>
            <div>
              <h2 id="scratchpad-heading" className={styles.sectionHeading}>
                Database Scratchpad
              </h2>
              <p className={styles.sectionSubtext}>
                {isConnected
                  ? "Verify live PostgreSQL reads, inserts, updates, and deletes in the starter items table."
                  : "Connect PostgreSQL locally or on Neon to activate live database reads and writes."}
              </p>
            </div>
            {health.database.postgresVersion && (
              <span className={styles.versionChip}>
                {health.database.postgresVersion}
              </span>
            )}
          </div>

          {errorBanner && (
            <div className={styles.errorBanner} role="alert">
              <span>{errorBanner}</span>
              <button
                id="dismiss-error-button"
                type="button"
                className={styles.dismissButton}
                onClick={() => setErrorBanner(null)}
              >
                Dismiss
              </button>
            </div>
          )}

          {isConnected ? (
            <>
              <form
                id="add-item-form"
                className={styles.form}
                onSubmit={handleCreateItem}
              >
                <label htmlFor="item-title-input" className="sr-only">
                  Record title
                </label>
                <input
                  id="item-title-input"
                  name="title"
                  type="text"
                  className={styles.textInput}
                  placeholder="Add a test record (e.g. Set up opening repertoire table)..."
                  maxLength={160}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  disabled={isSubmitting}
                />

                <label htmlFor="item-category-select" className="sr-only">
                  Category
                </label>
                <select
                  id="item-category-select"
                  name="category"
                  className={styles.selectInput}
                  value={category}
                  onChange={(e) => setCategory(e.target.value as ItemCategory)}
                  disabled={isSubmitting}
                >
                  {ITEM_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat.charAt(0).toUpperCase() + cat.slice(1)}
                    </option>
                  ))}
                </select>

                <button
                  id="add-item-button"
                  type="submit"
                  className={styles.primaryButton}
                  disabled={isSubmitting}
                >
                  {isSubmitting ? "Saving..." : "Add record"}
                </button>
              </form>

              <div className={styles.toolbar}>
                <div
                  className={styles.filterGroup}
                  role="group"
                  aria-label="Filter records"
                >
                  <button
                    id="filter-all-button"
                    type="button"
                    className={`${styles.filterButton} ${
                      filter === "all" ? styles.filterButtonActive : ""
                    }`}
                    onClick={() => setFilter("all")}
                  >
                    All ({items.length})
                  </button>
                  <button
                    id="filter-open-button"
                    type="button"
                    className={`${styles.filterButton} ${
                      filter === "open" ? styles.filterButtonActive : ""
                    }`}
                    onClick={() => setFilter("open")}
                  >
                    Open ({openCount})
                  </button>
                  <button
                    id="filter-done-button"
                    type="button"
                    className={`${styles.filterButton} ${
                      filter === "done" ? styles.filterButtonActive : ""
                    }`}
                    onClick={() => setFilter("done")}
                  >
                    Done ({doneCount})
                  </button>
                </div>

                <span className={styles.recordSummary}>
                  {filteredItems.length} shown
                </span>
              </div>

              {filteredItems.length === 0 ? (
                <div className={styles.emptyState}>
                  {items.length === 0
                    ? "No records yet. Add one above to write your first row to PostgreSQL."
                    : `No ${filter} records match this filter.`}
                </div>
              ) : (
                <ul className={styles.itemList}>
                  {filteredItems.map((item) => {
                    const isBusy = pendingIds.includes(item.id);
                    return (
                      <li key={item.id} className={styles.itemRow}>
                        <div className={styles.itemLeft}>
                          <input
                            id={`toggle-item-${item.id}`}
                            type="checkbox"
                            className={styles.checkbox}
                            checked={item.completed}
                            onChange={() => handleToggleItem(item)}
                            disabled={isBusy}
                            aria-label={`Mark "${item.title}" as ${
                              item.completed ? "open" : "done"
                            }`}
                          />
                          <label
                            htmlFor={`toggle-item-${item.id}`}
                            className={`${styles.itemTitle} ${
                              item.completed ? styles.itemTitleDone : ""
                            }`}
                          >
                            {item.title}
                          </label>
                        </div>

                        <div className={styles.itemRight}>
                          <span className={styles.categoryTag}>
                            {item.category}
                          </span>
                          <span
                            className={styles.itemDate}
                            suppressHydrationWarning
                          >
                            {formatUtcDate(item.createdAt)}
                          </span>
                          <button
                            id={`delete-item-${item.id}`}
                            type="button"
                            className={styles.deleteButton}
                            onClick={() => handleDeleteItem(item.id)}
                            disabled={isBusy}
                            aria-label={`Delete "${item.title}"`}
                          >
                            Delete
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          ) : (
            <div className={styles.setupBody}>
              <p className={styles.setupCallout}>
                {health.database.message ??
                  "PostgreSQL connection is not active yet."}
              </p>

              <div className={styles.setupColumns}>
                <div className={styles.setupColumn}>
                  <h3 className={styles.setupColumnTitle}>
                    Local PostgreSQL (Docker)
                  </h3>
                  <pre className={styles.codeBlock}>
                    {`cp .env.example .env.local\ndocker compose up -d\nnpm run db:migrate`}
                  </pre>
                </div>

                <div className={styles.setupColumn}>
                  <h3 className={styles.setupColumnTitle}>
                    Hosted (Vercel + Neon)
                  </h3>
                  <ol className={styles.setupSteps}>
                    <li>Import this repo into Vercel and add Neon Storage.</li>
                    <li>
                      Ensure <code>DATABASE_URL</code> and{" "}
                      <code>DATABASE_URL_UNPOOLED</code> are set.
                    </li>
                    <li>
                      Run <code>npm run db:migrate</code> against Neon, then
                      re-check.
                    </li>
                  </ol>
                </div>
              </div>

              <div className={styles.setupActions}>
                <button
                  id="recheck-connection-button"
                  type="button"
                  className={styles.primaryButton}
                  onClick={handleRecheck}
                  disabled={isCheckingHealth}
                >
                  {isCheckingHealth
                    ? "Checking connection..."
                    : "Re-check connection"}
                </button>
              </div>
            </div>
          )}
        </section>

        <section
          className={styles.blueprintSection}
          aria-labelledby="blueprint-heading"
        >
          <h2 id="blueprint-heading" className={styles.sectionHeading}>
            Starter Blueprint
          </h2>

          <div className={styles.blueprintGrid}>
            <div>
              <h3 className={styles.blueprintGroupTitle}>Data & Migrations</h3>
              <ul className={styles.blueprintList}>
                <li className={styles.blueprintItem}>
                  <code className={styles.blueprintPath}>src/db/schema.ts</code>
                  <span className={styles.blueprintDesc}>
                    Define PostgreSQL tables and TypeScript row types with
                    Drizzle.
                  </span>
                </li>
                <li className={styles.blueprintItem}>
                  <code className={styles.blueprintPath}>src/db/index.ts</code>
                  <span className={styles.blueprintDesc}>
                    Lazy pg connection pool safe for serverless and unconfigured
                    builds.
                  </span>
                </li>
                <li className={styles.blueprintItem}>
                  <code className={styles.blueprintPath}>drizzle/</code>
                  <span className={styles.blueprintDesc}>
                    Versioned SQL migrations generated via{" "}
                    <code>npm run db:generate</code>.
                  </span>
                </li>
              </ul>
            </div>

            <div>
              <h3 className={styles.blueprintGroupTitle}>API & Deployment</h3>
              <ul className={styles.blueprintList}>
                <li className={styles.blueprintItem}>
                  <code className={styles.blueprintPath}>
                    src/app/api/health
                  </code>
                  <span className={styles.blueprintDesc}>
                    Live readiness probe reporting PostgreSQL version, latency,
                    and schema state.
                  </span>
                </li>
                <li className={styles.blueprintItem}>
                  <code className={styles.blueprintPath}>
                    src/app/api/items
                  </code>
                  <span className={styles.blueprintDesc}>
                    Sample CRUD endpoints with Zod validation and Drizzle
                    queries.
                  </span>
                </li>
                <li className={styles.blueprintItem}>
                  <code className={styles.blueprintPath}>README.md</code>
                  <span className={styles.blueprintDesc}>
                    Step-by-step local Postgres and Vercel + Neon setup
                    instructions.
                  </span>
                </li>
              </ul>
            </div>
          </div>
        </section>
      </main>

      <footer className={styles.footer}>
        <div className={styles.footerInner}>
          <span>chesscoachliu · Next.js App Router + Drizzle ORM + Neon</span>
          <a id="health-api-link" href="/api/health" className={styles.footerLink}>
            GET /api/health
          </a>
        </div>
      </footer>
    </div>
  );
}
