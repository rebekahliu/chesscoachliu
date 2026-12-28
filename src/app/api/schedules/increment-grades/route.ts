import { metric } from "@vercel/functions";
import { handleSchedule } from "@vercel/schedules";
import { isDatabaseConfigured } from "@/db";
import { incrementAllStudentGrades } from "@/lib/grade-rollover";

export const POST = handleSchedule(async (metadata) => {
  if (!isDatabaseConfigured()) {
    console.warn(
      "[increment-grades] Skipping scheduled run: DATABASE_URL is not configured."
    );
    return;
  }

  const startedAt = performance.now();
  try {
    const result = await incrementAllStudentGrades({
      executionId: metadata.executionId,
      scheduledAt: metadata.scheduledAt,
    });
    const durationMs = Math.round(performance.now() - startedAt);
    const outcome = result.skipped ? "skipped" : "success";

    metric("grade_rollover.runs", 1, { outcome });
    metric("grade_rollover.updated_students", result.updatedCount, { outcome });
    metric("grade_rollover.duration_ms", durationMs, { outcome });

    console.log(
      `[increment-grades] execution=${metadata.executionId} scheduledAt=${metadata.scheduledAt.toISOString()} year=${result.rolloverYear} skipped=${result.skipped} total=${result.totalStudents} updated=${result.updatedCount} unchanged=${result.unchangedCount}`
    );
  } catch (err) {
    const durationMs = Math.round(performance.now() - startedAt);
    metric("grade_rollover.runs", 1, { outcome: "error" });
    metric("grade_rollover.duration_ms", durationMs, { outcome: "error" });
    throw err;
  }
});
