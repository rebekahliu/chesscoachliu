import { NextResponse } from "next/server";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
} from "@/lib/api-utils";
import { syncRatings } from "@/lib/ratings-sync";
import type { RatingSyncStreamEvent } from "@/lib/types";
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

  const syncOptions = {
    studentId: parsed.data.studentId,
    studentIds: parsed.data.studentIds,
    status: parsed.data.status,
    latestPublishedTopReportDate: parsed.data.latestPublishedTopReportDate,
    trigger: "manual" as const,
  };

  if (parsed.data.stream) {
    const encoder = new TextEncoder();
    let closed = false;

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: RatingSyncStreamEvent) => {
          if (closed || request.signal.aborted) return;
          try {
            controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
          } catch {
            closed = true;
          }
        };

        try {
          const summary = await syncRatings({
            ...syncOptions,
            signal: request.signal,
            onStart: (info) => {
              send({
                type: "start",
                syncedAt: info.syncedAt,
                totalStudents: info.totalStudents,
                latestPublishedTopReportDate: info.latestPublishedTopReportDate,
              });
            },
            onStudentSynced: (event) => {
              send({
                type: "student",
                completed: event.completed,
                total: event.total,
                result: event.result,
                patch: event.patch,
              });
            },
          });
          send({ type: "done", summary });
        } catch (err) {
          const isAbort =
            err instanceof Error &&
            (err.name === "AbortError" || err.name === "TimeoutError");
          if (!isAbort) {
            send({
              type: "error",
              error:
                err instanceof Error ? err.message : "Failed to sync ratings.",
            });
          }
        } finally {
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              // Stream already closed by client disconnect.
            }
          }
        }
      },
      cancel() {
        closed = true;
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  }

  try {
    const summary = await syncRatings(syncOptions);
    return NextResponse.json(summary, { status: 200 });
  } catch (err) {
    return databaseErrorResponse(err);
  }
}
