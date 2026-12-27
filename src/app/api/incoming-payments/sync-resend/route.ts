import { metric } from "@vercel/functions";
import { NextResponse } from "next/server";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
} from "@/lib/api-utils";
import { syncRecentResendEmails } from "@/lib/incoming-payments";

export async function POST() {
  const startedAt = performance.now();
  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  if (!process.env.RESEND_API_KEY?.trim()) {
    return NextResponse.json(
      { error: "RESEND_API_KEY is not configured." },
      { status: 503 }
    );
  }

  try {
    const result = await syncRecentResendEmails();
    const durationMs = Math.round(performance.now() - startedAt);
    metric("resend_sync_duration_ms", durationMs, { trigger: "manual" });
    metric("resend_sync_inserted_count", result.inserted, { trigger: "manual" });
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    metric("resend_sync_error_count", 1, { trigger: "manual" });
    if (err instanceof Error && err.message.startsWith("Resend API returned")) {
      return NextResponse.json({ error: err.message }, { status: 502 });
    }
    return databaseErrorResponse(err);
  }
}
