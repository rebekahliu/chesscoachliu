import { handleSchedule } from "@vercel/schedules";
import { isDatabaseConfigured } from "@/db";
import { syncRatings } from "@/lib/ratings-sync";

export const POST = handleSchedule(async (metadata) => {
  if (!isDatabaseConfigured()) {
    console.warn(
      "[sync-ratings] Skipping scheduled run: DATABASE_URL is not configured."
    );
    return;
  }

  const summary = await syncRatings({
    executionId: metadata.executionId,
    trigger: "schedule",
  });

  console.log(
    `[sync-ratings] execution=${metadata.executionId} scheduledAt=${metadata.scheduledAt.toISOString()} students=${summary.totalStudents} ok=${summary.succeeded} failed=${summary.failed} inserted=${summary.inserted} updated=${summary.updated} uscfApiCalls=${summary.uscfApiCalls ?? 0} officialFetched=${summary.officialSupplementsFetched ?? 0} standingsFetched=${summary.standingsFetched ?? 0}`
  );
});
