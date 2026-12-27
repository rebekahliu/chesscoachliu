import crypto from "node:crypto";

export interface ResendEmailListItem {
  id: string;
  to?: string[];
  from?: string;
  created_at?: string;
  subject?: string;
  message_id?: string;
}

export interface ResendReceivedEmail {
  id: string;
  to?: string[];
  from?: string;
  subject?: string;
  created_at?: string;
  text?: string | null;
  html?: string | null;
  headers?: Record<string, string | string[]> | null;
  message_id?: string | null;
}

function extractEmailAddress(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const angleMatch = trimmed.match(/<([^<>@\s]+@[^<>@\s]+)>/);
  if (angleMatch) {
    return angleMatch[1].trim().toLowerCase();
  }
  const plainMatch = trimmed.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
  return plainMatch ? plainMatch[1].trim().toLowerCase() : null;
}

/**
 * Verifies a Svix / Standard Webhooks HMAC-SHA256 signature against the exact raw body.
 * Throws an Error when headers are missing, timestamp is outside tolerance, or no v1 signature matches.
 */
export function verifySvixWebhookSignature(
  rawBody: string,
  headers: {
    id: string | null;
    timestamp: string | null;
    signature: string | null;
  },
  secret: string,
  toleranceSeconds = 300
): void {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) {
    throw new Error("Missing required Svix webhook headers.");
  }

  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum) || tsNum <= 0) {
    throw new Error("Invalid Svix timestamp header.");
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsNum) > toleranceSeconds) {
    throw new Error("Webhook timestamp is outside the allowed tolerance.");
  }

  const trimmedSecret = secret.trim();
  const secretBytes = Buffer.from(
    trimmedSecret.replace(/^whsec_/, ""),
    "base64"
  );
  if (secretBytes.length === 0) {
    throw new Error("Webhook signing secret is invalid.");
  }

  const signedContent = `${id}.${timestamp}.${rawBody}`;
  const expectedB64 = crypto
    .createHmac("sha256", secretBytes)
    .update(signedContent)
    .digest("base64");
  const expectedBuf = Buffer.from(expectedB64, "base64");

  const candidates = signature
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  for (const part of candidates) {
    const commaIdx = part.indexOf(",");
    if (commaIdx <= 0) continue;
    const version = part.slice(0, commaIdx);
    const sigB64 = part.slice(commaIdx + 1);
    if (version !== "v1" || !sigB64) continue;

    const sigBuf = Buffer.from(sigB64, "base64");
    if (
      sigBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(sigBuf, expectedBuf)
    ) {
      return;
    }
  }

  throw new Error("No matching Svix v1 signature found.");
}

/**
 * Generates valid Svix webhook headers for local testing scripts.
 */
export function signSvixWebhookForTest(
  rawBody: string,
  secret: string,
  svixId: string = `msg_${crypto.randomBytes(12).toString("hex")}`,
  timestampSec: number = Math.floor(Date.now() / 1000)
): {
  "svix-id": string;
  "svix-timestamp": string;
  "svix-signature": string;
} {
  const secretBytes = Buffer.from(secret.trim().replace(/^whsec_/, ""), "base64");
  const timestamp = String(timestampSec);
  const signedContent = `${svixId}.${timestamp}.${rawBody}`;
  const sigB64 = crypto
    .createHmac("sha256", secretBytes)
    .update(signedContent)
    .digest("base64");
  return {
    "svix-id": svixId,
    "svix-timestamp": timestamp,
    "svix-signature": `v1,${sigB64}`,
  };
}

export function matchesConfiguredReceivingAddress(
  toList: string[] | undefined | null,
  configuredAddress: string | undefined | null
): boolean {
  const target = extractEmailAddress(configuredAddress);
  if (!target) {
    return true;
  }
  if (!Array.isArray(toList) || toList.length === 0) {
    return false;
  }
  return toList.some((entry) => extractEmailAddress(entry) === target);
}

export function matchesAllowedForwarders(
  fromHeader: string | undefined | null,
  allowedCsv: string | undefined | null
): boolean {
  const allowedList = (allowedCsv ?? "")
    .split(",")
    .map((s) => extractEmailAddress(s) ?? s.trim().toLowerCase())
    .filter(Boolean);

  if (allowedList.length === 0) {
    return true;
  }

  const sender = extractEmailAddress(fromHeader);
  if (!sender) {
    return false;
  }

  return allowedList.includes(sender);
}

export async function fetchResendReceivedEmail(
  emailId: string,
  apiKey: string
): Promise<ResendReceivedEmail> {
  const url = `https://api.resend.com/emails/receiving/${encodeURIComponent(
    emailId
  )}`;
  const res = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${apiKey.trim()}`,
      Accept: "application/json",
    },
    cache: "no-store",
  });

  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    throw new Error(
      `Resend API returned HTTP ${res.status} fetching received email${
        bodyText ? `: ${bodyText.slice(0, 200)}` : ""
      }`
    );
  }

  const data = (await res.json()) as ResendReceivedEmail;
  if (!data || typeof data.id !== "string") {
    throw new Error("Unexpected response from Resend receiving API.");
  }
  return data;
}

export async function listResendReceivedEmails(
  apiKey: string,
  limit = 50
): Promise<ResendEmailListItem[]> {
  const clampedLimit = Math.max(1, Math.min(100, Math.round(limit)));
  const url = `https://api.resend.com/emails/receiving?limit=${clampedLimit}`;
  const res = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${apiKey.trim()}`,
      Accept: "application/json",
    },
    cache: "no-store",
  });

  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    throw new Error(
      `Resend API returned HTTP ${res.status} listing received emails${
        bodyText ? `: ${bodyText.slice(0, 200)}` : ""
      }`
    );
  }

  const json = (await res.json()) as { data?: ResendEmailListItem[] };
  return Array.isArray(json?.data) ? json.data : [];
}
