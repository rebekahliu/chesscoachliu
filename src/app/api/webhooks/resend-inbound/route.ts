import { metric } from "@vercel/functions";
import { NextResponse } from "next/server";
import {
  databaseErrorResponse,
  ensureDatabaseConfigured,
} from "@/lib/api-utils";
import { ingestResendEmailRecord } from "@/lib/incoming-payments";
import {
  fetchResendReceivedEmail,
  matchesAllowedForwarders,
  matchesConfiguredReceivingAddress,
  verifySvixWebhookSignature,
} from "@/lib/resend-inbound";
import { resendWebhookEnvelopeSchema } from "@/lib/validation";

export async function POST(request: Request) {
  const startedAt = performance.now();
  const webhookSecret = process.env.RESEND_WEBHOOK_SECRET?.trim();
  const apiKey = process.env.RESEND_API_KEY?.trim();

  if (!webhookSecret || !apiKey) {
    metric("resend_inbound_webhook_count", 1, { outcome: "unconfigured" });
    return NextResponse.json(
      { error: "Resend inbound webhook is not configured." },
      { status: 503 }
    );
  }

  const unconfiguredDb = ensureDatabaseConfigured();
  if (unconfiguredDb) {
    metric("resend_inbound_webhook_count", 1, { outcome: "db_unconfigured" });
    return unconfiguredDb;
  }

  // Must read raw body text BEFORE JSON parsing for Svix HMAC verification.
  const rawBody = await request.text();
  try {
    verifySvixWebhookSignature(
      rawBody,
      {
        id: request.headers.get("svix-id"),
        timestamp: request.headers.get("svix-timestamp"),
        signature: request.headers.get("svix-signature"),
      },
      webhookSecret
    );
  } catch (err) {
    metric("resend_inbound_webhook_count", 1, { outcome: "invalid_signature" });
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Invalid webhook signature.",
      },
      { status: 400 }
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    metric("resend_inbound_webhook_count", 1, { outcome: "invalid_json" });
    return NextResponse.json(
      { error: "Invalid JSON payload." },
      { status: 400 }
    );
  }

  const envelope = resendWebhookEnvelopeSchema.safeParse(parsedJson);
  if (!envelope.success) {
    metric("resend_inbound_webhook_count", 1, { outcome: "invalid_envelope" });
    return NextResponse.json(
      { error: "Unexpected webhook payload shape." },
      { status: 400 }
    );
  }

  if (envelope.data.type !== "email.received") {
    metric("resend_inbound_webhook_count", 1, { outcome: "ignored_event_type" });
    return NextResponse.json(
      { ignored: true, reason: "event_type" },
      { status: 200 }
    );
  }

  const configuredAddress = process.env.RESEND_RECEIVING_ADDRESS?.trim();
  if (
    !matchesConfiguredReceivingAddress(envelope.data.data.to, configuredAddress)
  ) {
    metric("resend_inbound_webhook_count", 1, {
      outcome: "ignored_address_mismatch",
    });
    return NextResponse.json(
      { ignored: true, reason: "receiving_address_mismatch" },
      { status: 200 }
    );
  }

  try {
    const emailRecord = await fetchResendReceivedEmail(
      envelope.data.data.email_id,
      apiKey
    );

    if (
      !matchesConfiguredReceivingAddress(emailRecord.to, configuredAddress)
    ) {
      metric("resend_inbound_webhook_count", 1, {
        outcome: "ignored_address_mismatch",
      });
      return NextResponse.json(
        { ignored: true, reason: "receiving_address_mismatch" },
        { status: 200 }
      );
    }

    const allowedForwarders = process.env.ALLOWED_PAYMENT_FORWARDERS?.trim();
    if (!matchesAllowedForwarders(emailRecord.from, allowedForwarders)) {
      metric("resend_inbound_webhook_count", 1, {
        outcome: "ignored_sender_not_allowed",
      });
      return NextResponse.json(
        { ignored: true, reason: "sender_not_allowed" },
        { status: 200 }
      );
    }

    const outcome = await ingestResendEmailRecord(emailRecord);
    const durationMs = Math.round(performance.now() - startedAt);
    metric("resend_inbound_webhook_duration_ms", durationMs, {
      outcome: outcome.outcome,
    });
    metric("resend_inbound_webhook_count", 1, { outcome: outcome.outcome });

    if (outcome.outcome === "duplicate") {
      return NextResponse.json({ status: "duplicate" }, { status: 200 });
    }
    return NextResponse.json(
      { status: "inserted", id: outcome.id },
      { status: 201 }
    );
  } catch (err) {
    metric("resend_inbound_webhook_count", 1, { outcome: "error" });
    return databaseErrorResponse(err);
  }
}
