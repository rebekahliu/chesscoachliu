import type { DatabaseStatus } from "@/lib/types";

export default function DbBanner({ dbStatus }: { dbStatus: DatabaseStatus }) {
  if (dbStatus.status === "connected") {
    return null;
  }

  const isError = dbStatus.status === "error";
  const title =
    dbStatus.status === "unconfigured"
      ? "Database not configured yet"
      : dbStatus.status === "needs_migration"
        ? "Database migration required"
        : "Database connection issue";

  return (
    <div
      className={`banner ${isError ? "banner-err" : "banner-warn"}`}
      role="status"
    >
      <div>
        <strong>{title}:</strong>{" "}
        {dbStatus.message ??
          "Set DATABASE_URL to your Neon PostgreSQL connection string and run npm run db:migrate."}
      </div>
    </div>
  );
}
