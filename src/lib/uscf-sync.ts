import type { RatingSyncResultDto } from "./types";

const DEFAULT_USCF_API_BASE_URL = "https://ratings-api.uschess.org";
const REQUEST_TIMEOUT_MS = 10_000;

export interface ParsedUscfRating {
  rating: number;
  isProvisional: boolean;
  provisionalGames: number | null;
}

export interface ParsedUscfOfficialRating extends ParsedUscfRating {
  supplementDate: string;
}

export interface ParsedUscfStanding {
  definitionId: string;
  type: string;
  reportDate: string;
  ranking: number;
}

export interface UscfPlayerRatings {
  uscfId: string;
  current: ParsedUscfRating | null;
  activeOfficial: ParsedUscfOfficialRating | null;
  upcomingOfficial: ParsedUscfOfficialRating | null;
  standings: ParsedUscfStanding[];
}

interface RawMemberRating {
  rating?: unknown;
  ratingSystem?: unknown;
  isProvisional?: unknown;
  gamesPlayed?: unknown;
}

interface RawMemberResponse {
  ratings?: unknown;
}

interface RawSupplementRating {
  source?: unknown;
  ratingSystem?: unknown;
  rating?: unknown;
  provisionalGameCount?: unknown;
}

interface RawSupplementItem {
  ratingSupplementDate?: unknown;
  ratings?: unknown;
}

interface RawSupplementsResponse {
  items?: unknown;
}

interface RawTopPlayerEntry {
  id?: unknown;
  ordinal?: unknown;
}

interface RawTopPlayerReportItem {
  topPlayerReportDefinitionId?: unknown;
  reportDate?: unknown;
  name?: unknown;
  ratingSource?: unknown;
  isAnyFed?: unknown;
  topPlayers?: unknown;
}

interface RawTopPlayerReportsResponse {
  items?: unknown;
}

function getApiBaseUrl(): string {
  return (
    process.env.USCF_API_BASE_URL?.trim() || DEFAULT_USCF_API_BASE_URL
  ).replace(/\/+$/, "");
}

function getApiKey(): string | null {
  return process.env.USCF_API_KEY?.trim() || null;
}

function buildHeaders(apiKey: string | null): HeadersInit {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "chesscoachliu/1.0",
  };
  if (apiKey) {
    headers["X-Api-Key"] = apiKey;
  }
  return headers;
}

function isRegularRatingSystem(value: unknown): boolean {
  return value === "R" || value === "OverTheBoardRegular";
}

function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    return Math.min(15_000, Math.max(500, seconds * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isNaN(dateMs)) return null;
  const diffMs = dateMs - Date.now();
  return Math.min(15_000, Math.max(500, diffMs));
}

async function fetchJsonWithRetry(
  url: string,
  headers: HeadersInit,
  maxAttempts = 4
): Promise<Response> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = await fetch(url, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      cache: "no-store",
    });

    if ((res.status === 429 || res.status === 503) && attempt < maxAttempts) {
      const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
      const delayMs =
        retryAfterMs ??
        Math.min(
          12_000,
          1000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 400)
        );
      await res.body?.cancel().catch(() => {});
      await sleep(delayMs);
      continue;
    }

    return res;
  }

  throw new Error("Unexpected retry loop termination.");
}

function parseCurrentRating(payload: RawMemberResponse): ParsedUscfRating | null {
  if (!Array.isArray(payload.ratings)) return null;
  const entry = (payload.ratings as RawMemberRating[]).find(
    (item) =>
      item &&
      isRegularRatingSystem(item.ratingSystem) &&
      typeof item.rating === "number" &&
      Number.isFinite(item.rating)
  );
  if (!entry || typeof entry.rating !== "number") return null;

  const isProvisional = Boolean(entry.isProvisional);
  const provisionalGames =
    isProvisional &&
    typeof entry.gamesPlayed === "number" &&
    Number.isFinite(entry.gamesPlayed) &&
    entry.gamesPlayed >= 0 &&
    entry.gamesPlayed < 26
      ? Math.trunc(entry.gamesPlayed)
      : null;

  return {
    rating: Math.round(entry.rating),
    isProvisional,
    provisionalGames,
  };
}

function parseOfficialSupplements(
  payload: RawSupplementsResponse,
  todayIso: string
): {
  activeOfficial: ParsedUscfOfficialRating | null;
  upcomingOfficial: ParsedUscfOfficialRating | null;
} {
  if (!Array.isArray(payload.items)) {
    return { activeOfficial: null, upcomingOfficial: null };
  }

  const parsed: ParsedUscfOfficialRating[] = [];
  for (const rawItem of payload.items as RawSupplementItem[]) {
    if (!rawItem || !isIsoDate(rawItem.ratingSupplementDate)) continue;
    if (!Array.isArray(rawItem.ratings)) continue;

    const regular = (rawItem.ratings as RawSupplementRating[]).find(
      (entry) =>
        entry &&
        (isRegularRatingSystem(entry.source) ||
          isRegularRatingSystem(entry.ratingSystem)) &&
        typeof entry.rating === "number" &&
        Number.isFinite(entry.rating)
    );
    if (!regular || typeof regular.rating !== "number") continue;

    const provCount =
      typeof regular.provisionalGameCount === "number" &&
      Number.isFinite(regular.provisionalGameCount)
        ? Math.trunc(regular.provisionalGameCount)
        : null;
    const isProvisional = provCount !== null && provCount >= 0 && provCount < 26;

    parsed.push({
      supplementDate: rawItem.ratingSupplementDate,
      rating: Math.round(regular.rating),
      isProvisional,
      provisionalGames: isProvisional ? provCount : null,
    });
  }

  const activeCandidates = parsed
    .filter((item) => item.supplementDate <= todayIso)
    .sort((a, b) => b.supplementDate.localeCompare(a.supplementDate));

  const upcomingCandidates = parsed
    .filter((item) => item.supplementDate > todayIso)
    .sort((a, b) => a.supplementDate.localeCompare(b.supplementDate));

  return {
    activeOfficial: activeCandidates[0] ?? null,
    upcomingOfficial: upcomingCandidates[0] ?? null,
  };
}

function formatTopListType(definitionId: string, name: string): string {
  const trimmedName = name.trim();
  if (
    definitionId === "RegularOverall" ||
    trimmedName.toLowerCase() === "overall"
  ) {
    return "USCF Top 100";
  }
  if (
    definitionId === "WomensRegular" ||
    trimmedName.toLowerCase() === "women"
  ) {
    return "USCF Women's Top 100";
  }
  return `USCF ${trimmedName} Top 100`;
}

export function parseTopPlayerReports(
  payload: RawTopPlayerReportsResponse,
  uscfId: string,
  maxMonths = 3
): ParsedUscfStanding[] {
  if (!Array.isArray(payload.items)) {
    return [];
  }

  const candidates: ParsedUscfStanding[] = [];
  for (const rawItem of payload.items as RawTopPlayerReportItem[]) {
    if (!rawItem) continue;
    if (!isRegularRatingSystem(rawItem.ratingSource)) continue;

    const definitionId =
      typeof rawItem.topPlayerReportDefinitionId === "string"
        ? rawItem.topPlayerReportDefinitionId.trim()
        : "";
    if (!definitionId || definitionId.endsWith("AnyFed") || rawItem.isAnyFed) {
      continue;
    }

    if (!isIsoDate(rawItem.reportDate)) continue;

    const name = typeof rawItem.name === "string" ? rawItem.name.trim() : "";
    if (!name) continue;

    if (!Array.isArray(rawItem.topPlayers) || rawItem.topPlayers.length === 0) {
      continue;
    }
    const entries = rawItem.topPlayers as RawTopPlayerEntry[];
    const match =
      entries.find((entry) => entry && String(entry.id ?? "") === uscfId) ??
      entries[0];
    if (
      !match ||
      typeof match.ordinal !== "number" ||
      !Number.isInteger(match.ordinal) ||
      match.ordinal < 1 ||
      match.ordinal > 100
    ) {
      continue;
    }

    candidates.push({
      definitionId,
      type: formatTopListType(definitionId, name),
      reportDate: rawItem.reportDate,
      ranking: match.ordinal,
    });
  }

  candidates.sort((a, b) => {
    const dateCmp = b.reportDate.localeCompare(a.reportDate);
    if (dateCmp !== 0) return dateCmp;
    return a.ranking - b.ranking;
  });

  const allowedMonths = new Set<string>();
  const deduped = new Map<string, ParsedUscfStanding>();
  for (const item of candidates) {
    if (!allowedMonths.has(item.reportDate)) {
      if (allowedMonths.size >= maxMonths) {
        break;
      }
      allowedMonths.add(item.reportDate);
    }

    const key = `${item.reportDate}|${item.type}`;
    const existing = deduped.get(key);
    if (!existing || item.ranking < existing.ranking) {
      deduped.set(key, item);
    }
  }

  return Array.from(deduped.values());
}

export async function fetchUscfPlayerRatings(
  rawUscfId: string
): Promise<UscfPlayerRatings> {
  const uscfId = rawUscfId.trim();
  if (!/^\d{5,12}$/.test(uscfId)) {
    throw new Error(`Invalid USCF ID "${uscfId}" (expected 5–12 digits).`);
  }

  const baseUrl = getApiBaseUrl();
  const apiKey = getApiKey();
  const headers = buildHeaders(apiKey);
  const interCallDelayMs = apiKey ? 50 : 150;

  // Fetch current (live) member profile.
  let memberRes: Response;
  if (apiKey) {
    memberRes = await fetchJsonWithRetry(
      `${baseUrl}/api/v2/members/${uscfId}`,
      headers
    );
    if (memberRes.status === 404 || memberRes.status === 405) {
      memberRes = await fetchJsonWithRetry(
        `${baseUrl}/api/v1/members/${uscfId}`,
        headers
      );
    }
  } else {
    memberRes = await fetchJsonWithRetry(
      `${baseUrl}/api/v1/members/${uscfId}`,
      headers
    );
  }

  if (!memberRes.ok) {
    throw new Error(
      `USCF member lookup failed for ${uscfId} (HTTP ${memberRes.status}).`
    );
  }
  const memberPayload = (await memberRes.json()) as RawMemberResponse;
  const current = parseCurrentRating(memberPayload);

  // Fetch monthly official rating supplements.
  await sleep(interCallDelayMs);
  const supRes = await fetchJsonWithRetry(
    `${baseUrl}/api/v1/members/${uscfId}/rating-supplements?Offset=0&Size=3`,
    headers
  );
  if (!supRes.ok) {
    throw new Error(
      `USCF rating supplements lookup failed for ${uscfId} (HTTP ${supRes.status}).`
    );
  }
  const supPayload = (await supRes.json()) as RawSupplementsResponse;
  const todayIso = new Date().toISOString().slice(0, 10);
  const { activeOfficial, upcomingOfficial } = parseOfficialSupplements(
    supPayload,
    todayIso
  );

  // Fetch monthly Top-100 player report rankings.
  await sleep(interCallDelayMs);
  const reportsRes = await fetchJsonWithRetry(
    `${baseUrl}/api/v1/members/${uscfId}/top-player-reports?Offset=0&Size=25`,
    headers
  );
  let standings: ParsedUscfStanding[] = [];
  if (reportsRes.status === 404) {
    standings = [];
  } else if (!reportsRes.ok) {
    console.warn(
      `[uscf-sync] top-player-reports skipped for ${uscfId} (HTTP ${reportsRes.status})`
    );
    standings = [];
  } else {
    const reportsPayload =
      (await reportsRes.json()) as RawTopPlayerReportsResponse;
    standings = parseTopPlayerReports(reportsPayload, uscfId, 3);
  }

  return {
    uscfId,
    current,
    activeOfficial,
    upcomingOfficial,
    standings,
  };
}

export async function syncUscfRatings(options?: {
  studentId?: number;
  executionId?: string;
  trigger?: "schedule" | "manual";
}): Promise<RatingSyncResultDto> {
  const { syncRatings } = await import("./ratings-sync");
  return syncRatings(options);
}
