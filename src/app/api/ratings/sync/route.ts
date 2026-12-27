import { NextResponse } from "next/server";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
} from "@/lib/api-utils";
import { syncRatings } from "@/lib/ratings-sync";
import { ratingSyncInputSchema } from "@/lib/validation";

export async function POST(request: Request) {
  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  let rawBody: unknown = {};
  const text = await request.text();
  if (text.trim().length > 0) {
    try {
      rawBody = JSON.parse(text);
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 }
      );
    }
  }

  const parsed = ratingSyncInputSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid sync payload.",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  try {
    const summary = await syncRatings({
      studentId: parsed.data.studentId,
      status: parsed.data.status,
      trigger: "manual",
    });
    return NextResponse.json(summary, { status: 200 });
  } catch (err) {
    return databaseErrorResponse(err);
  }
}
