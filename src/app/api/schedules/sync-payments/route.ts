import { metric } from "@vercel/functions";
import { handleSchedule } from "@vercel/schedules";
import { isDatabaseConfigured } from "@/db";
import { syncRecentResendEmails } from "@/lib/incoming-payments";

export const POST = handleSchedule(async (metadata) => {
  if (!isDatabaseConfigured()) {
    console.warn(
      "[sync-payments] Skipping scheduled run: DATABASE_URL is not configured."
    );
    return;
  }

  if (!process.env.RESEND_API_KEY?.trim()) {
    console.warn(
      "[sync-payments] Skipping scheduled run: RESEND_API_KEY is not configured."
    );
    return;
  }

  const startedAt = performance.now();
  try {
    const result = await syncRecentResendEmails();
    const durationMs = Math.round(performance.now() - startedAt);
    metric("resend_sync_duration_ms", durationMs, { trigger: "schedule" });
    metric("resend_sync_inserted_count", result.inserted, {
      trigger: "schedule",
    });

    console.log(
      `[sync-payments] execution=${metadata.executionId} scheduledAt=${metadata.scheduledAt.toISOString()} fetched=${result.fetched} matched=${result.matchedAddress} inserted=${result.inserted} duplicates=${result.duplicates} errors=${result.errors}`
    );
  } catch (err) {
    metric("resend_sync_error_count", 1, { trigger: "schedule" });
    throw err;
  }
});
