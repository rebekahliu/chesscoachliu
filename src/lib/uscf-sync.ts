import { getCurrentPacificTime } from "./pacific-time";
import type { RatingSyncResultDto } from "./types";

const DEFAULT_USCF_API_BASE_URL = "https://ratings-api.uschess.org";
const REQUEST_TIMEOUT_MS = 10_000;

export interface ParsedUscfRating {
  rating: number;
  isProvisional: boolean;
  provisionalGames: number | null;
}

export interface ParsedUscfSectionRating extends ParsedUscfRating {
  endDate: string | null;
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

export class UscfRateLimitError extends Error {
  readonly status: number;
  readonly retryAfterMs: number | null;

  constructor(message: string, status: number, retryAfterMs: number | null = null) {
    super(message);
    this.name = "UscfRateLimitError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export function isUscfRateLimitError(err: unknown): err is UscfRateLimitError {
  return err instanceof UscfRateLimitError;
}

export interface UscfRateLimitState {
  cooldownUntilMs: number;
  rateLimitHits: number;
  consecutiveRateLimitErrors: number;
  minIntervalMs: number;
  nextRequestAtMs: number;
  pacingQueue: Promise<void>;
}

export function createUscfRateLimitState(
  hasApiKey: boolean = Boolean(getApiKey())
): UscfRateLimitState {
  return {
    cooldownUntilMs: 0,
    rateLimitHits: 0,
    consecutiveRateLimitErrors: 0,
    minIntervalMs: hasApiKey ? 80 : 250,
    nextRequestAtMs: 0,
    pacingQueue: Promise.resolve(),
  };
}

export interface FetchUscfPlayerRatingsOptions {
  includeOfficialSupplements?: boolean;
  shouldFetchSupplements?: (
    latestSection: ParsedUscfSectionRating | null
  ) => boolean;
  includeTopPlayerReports?: boolean;
  shouldFetchTopPlayerReports?: (
    latestSection: ParsedUscfSectionRating | null
  ) => boolean;
  hasKnownOfficialRating?: boolean;
  hasKnownRating?: boolean;
  rateLimitState?: UscfRateLimitState;
  signal?: AbortSignal;
}

export interface UscfPlayerRatings {
  uscfId: string;
  current: ParsedUscfRating | null;
  latestSectionDate: string | null;
  activeOfficial: ParsedUscfOfficialRating | null;
  upcomingOfficial: ParsedUscfOfficialRating | null;
  officialSupplementsFetched: boolean;
  standings: ParsedUscfStanding[];
  standingsFetched: boolean;
  latestStandingReportDate: string | null;
  apiCallsMade: number;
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

interface RawSectionRatingRecord {
  ratingSource?: unknown;
  ratingSystem?: unknown;
  postRating?: unknown;
  postProvisionalGameCount?: unknown;
}

interface RawMemberSectionItem {
  endDate?: unknown;
  startDate?: unknown;
  ratingRecords?: unknown;
}

interface RawMemberSectionsResponse {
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

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) {
    return Promise.reject(
      signal.reason ?? new DOMException("Aborted", "AbortError")
    );
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function acquireUscfRequestSlot(
  state: UscfRateLimitState,
  signal?: AbortSignal
): Promise<void> {
  const slotPromise = state.pacingQueue.then(async () => {
    const waitMs = Math.max(state.nextRequestAtMs, state.cooldownUntilMs) - Date.now();
    if (waitMs > 0) {
      await sleep(waitMs, signal);
    } else if (signal?.aborted) {
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    }
    state.nextRequestAtMs = Date.now() + state.minIntervalMs;
  });
  state.pacingQueue = slotPromise.catch(() => {});
  return slotPromise;
}

export function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    return Math.min(8_000, Math.max(500, seconds * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isNaN(dateMs)) return null;
  const diffMs = dateMs - Date.now();
  return Math.min(8_000, Math.max(500, diffMs));
}

async function fetchJsonWithRetry(
  url: string,
  headers: HeadersInit,
  maxAttempts = 3,
  rateLimitState?: UscfRateLimitState,
  signal?: AbortSignal
): Promise<Response> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    }
    if (rateLimitState) {
      await acquireUscfRequestSlot(rateLimitState, signal);
    }

    const timeoutSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const requestSignal = signal
      ? AbortSignal.any([timeoutSignal, signal])
      : timeoutSignal;

    const res = await fetch(url, {
      method: "GET",
      headers,
      signal: requestSignal,
      cache: "no-store",
    });

    if (res.status === 429 || res.status === 503) {
      if (rateLimitState) {
        rateLimitState.rateLimitHits++;
        rateLimitState.minIntervalMs = Math.min(
          1000,
          Math.round(rateLimitState.minIntervalMs * 1.5)
        );
      }

      if (attempt < maxAttempts) {
        const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
        const delayMs =
          retryAfterMs ??
          Math.min(
            5_000,
            1200 * 2 ** (attempt - 1) + Math.floor(Math.random() * 400)
          );
        if (rateLimitState) {
          rateLimitState.cooldownUntilMs = Math.max(
            rateLimitState.cooldownUntilMs,
            Date.now() + delayMs
          );
        }
        await res.body?.cancel().catch(() => {});
        await sleep(delayMs, signal);
        continue;
      }

      if (rateLimitState) {
        rateLimitState.consecutiveRateLimitErrors++;
        rateLimitState.cooldownUntilMs = Math.max(
          rateLimitState.cooldownUntilMs,
          Date.now() + 2_500
        );
      }
      return res;
    }

    if (rateLimitState) {
      rateLimitState.consecutiveRateLimitErrors = 0;
    }

    return res;
  }

  throw new Error("Unexpected retry loop termination.");
}

// `/api/v1/members/{id}` returns the member's currently published official rating
// (not post-event live ratings), used as a fallback when no rated sections or supplements exist.
function parseMemberOfficialRating(
  payload: RawMemberResponse
): ParsedUscfRating | null {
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

export function parseLatestSectionWithDate(
  payload: RawMemberSectionsResponse
): ParsedUscfSectionRating | null {
  if (!Array.isArray(payload.items)) return null;

  const candidates: Array<{
    dateKey: string;
    idx: number;
    parsed: ParsedUscfSectionRating;
  }> = [];

  (payload.items as RawMemberSectionItem[]).forEach((item, idx) => {
    if (!item || !Array.isArray(item.ratingRecords)) return;
    const rec = (item.ratingRecords as RawSectionRatingRecord[]).find(
      (entry) =>
        entry &&
        (isRegularRatingSystem(entry.ratingSource) ||
          isRegularRatingSystem(entry.ratingSystem)) &&
        typeof entry.postRating === "number" &&
        Number.isFinite(entry.postRating)
    );
    if (!rec || typeof rec.postRating !== "number") return;

    const dateKey = isIsoDate(item.endDate)
      ? item.endDate
      : isIsoDate(item.startDate)
        ? item.startDate
        : "";
    const provCount =
      typeof rec.postProvisionalGameCount === "number" &&
      Number.isFinite(rec.postProvisionalGameCount)
        ? Math.trunc(rec.postProvisionalGameCount)
        : null;
    const isProvisional = provCount !== null && provCount >= 0 && provCount < 26;

    candidates.push({
      dateKey,
      idx,
      parsed: {
        rating: Math.round(rec.postRating),
        isProvisional,
        provisionalGames: isProvisional ? provCount : null,
        endDate: dateKey || null,
      },
    });
  });

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    const dateCmp = b.dateKey.localeCompare(a.dateKey);
    if (dateCmp !== 0) return dateCmp;
    return a.idx - b.idx;
  });

  return candidates[0].parsed;
}

export function parseLatestSectionRating(
  payload: RawMemberSectionsResponse
): ParsedUscfRating | null {
  const latest = parseLatestSectionWithDate(payload);
  if (!latest) return null;
  return {
    rating: latest.rating,
    isProvisional: latest.isProvisional,
    provisionalGames: latest.provisionalGames,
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

/**
 * Probes `/api/v1/top-players/RegularOverall` once per sync run to discover
 * the latest globally published Top-100 reportDate (YYYY-MM-01).
 */
export async function fetchLatestUscfTopReportDate(
  rateLimitState?: UscfRateLimitState,
  signal?: AbortSignal
): Promise<string | null> {
  const baseUrl = getApiBaseUrl();
  const apiKey = getApiKey();
  const headers = buildHeaders(apiKey);
  try {
    const res = await fetchJsonWithRetry(
      `${baseUrl}/api/v1/top-players/RegularOverall`,
      headers,
      2,
      rateLimitState,
      signal
    );
    if (!res.ok) {
      console.warn(
        `[uscf-sync] top-players probe skipped (HTTP ${res.status})`
      );
      return null;
    }
    const payload = (await res.json()) as { reportDate?: unknown };
    return isIsoDate(payload.reportDate) ? payload.reportDate : null;
  } catch (err) {
    console.warn(
      `[uscf-sync] top-players probe failed: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
    return null;
  }
}

export async function fetchUscfPlayerRatings(
  rawUscfId: string,
  options?: FetchUscfPlayerRatingsOptions
): Promise<UscfPlayerRatings> {
  const includeTopPlayerReports = options?.includeTopPlayerReports ?? true;
  const hasKnownOfficialRating = options?.hasKnownOfficialRating ?? false;
  const hasKnownRating = options?.hasKnownRating ?? false;
  const rateLimitState = options?.rateLimitState;
  const signal = options?.signal;
  const uscfId = rawUscfId.trim();
  if (!/^\d{5,12}$/.test(uscfId)) {
    throw new Error(`Invalid USCF ID "${uscfId}" (expected 5–12 digits).`);
  }

  const baseUrl = getApiBaseUrl();
  const apiKey = getApiKey();
  const headers = buildHeaders(apiKey);
  const interCallDelayMs = apiKey ? 50 : 150;
  let apiCallsMade = 0;

  // 1. Always fetch latest rated sections first for real-time (post-event) Regular rating.
  const sectionsRes = await fetchJsonWithRetry(
    `${baseUrl}/api/v1/members/${uscfId}/sections?RatingSource=R&Offset=0&Size=5`,
    headers,
    3,
    rateLimitState,
    signal
  );
  apiCallsMade++;
  let latestSection: ParsedUscfSectionRating | null = null;
  if (sectionsRes.status === 404) {
    latestSection = null;
  } else if (sectionsRes.status === 429 || sectionsRes.status === 503) {
    throw new UscfRateLimitError(
      `USCF rated sections lookup failed for ${uscfId} (HTTP ${sectionsRes.status}).`,
      sectionsRes.status,
      parseRetryAfterMs(sectionsRes.headers.get("retry-after"))
    );
  } else if (!sectionsRes.ok) {
    throw new Error(
      `USCF rated sections lookup failed for ${uscfId} (HTTP ${sectionsRes.status}).`
    );
  } else {
    const sectionsPayload =
      (await sectionsRes.json()) as RawMemberSectionsResponse;
    latestSection = parseLatestSectionWithDate(sectionsPayload);
  }

  // 2. Conditionally fetch monthly official rating supplements.
  const shouldFetchSupplements = options?.shouldFetchSupplements
    ? options.shouldFetchSupplements(latestSection)
    : (options?.includeOfficialSupplements ?? true);
  let activeOfficial: ParsedUscfOfficialRating | null = null;
  let upcomingOfficial: ParsedUscfOfficialRating | null = null;
  let officialSupplementsFetched = false;
  if (shouldFetchSupplements) {
    if (!rateLimitState) await sleep(interCallDelayMs, signal);
    const supRes = await fetchJsonWithRetry(
      `${baseUrl}/api/v1/members/${uscfId}/rating-supplements?Offset=0&Size=3`,
      headers,
      3,
      rateLimitState,
      signal
    );
    apiCallsMade++;
    if (supRes.status === 429 || supRes.status === 503) {
      throw new UscfRateLimitError(
        `USCF rating supplements lookup failed for ${uscfId} (HTTP ${supRes.status}).`,
        supRes.status,
        parseRetryAfterMs(supRes.headers.get("retry-after"))
      );
    }
    if (!supRes.ok) {
      throw new Error(
        `USCF rating supplements lookup failed for ${uscfId} (HTTP ${supRes.status}).`
      );
    }
    const supPayload = (await supRes.json()) as RawSupplementsResponse;
    const todayIso = getCurrentPacificTime().date;
    const parsedSupplements = parseOfficialSupplements(supPayload, todayIso);
    activeOfficial = parsedSupplements.activeOfficial;
    upcomingOfficial = parsedSupplements.upcomingOfficial;
    officialSupplementsFetched = true;
  }

  // 3. Fallback-only member profile lookup when no rated sections or known ratings exist.
  let memberOfficial: ParsedUscfRating | null = null;
  if (
    latestSection === null &&
    activeOfficial === null &&
    upcomingOfficial === null &&
    !hasKnownOfficialRating &&
    !hasKnownRating
  ) {
    if (!rateLimitState) await sleep(interCallDelayMs, signal);
    let memberRes: Response;
    if (apiKey) {
      memberRes = await fetchJsonWithRetry(
        `${baseUrl}/api/v2/members/${uscfId}`,
        headers,
        3,
        rateLimitState,
        signal
      );
      apiCallsMade++;
      if (memberRes.status === 404 || memberRes.status === 405) {
        if (!rateLimitState) await sleep(interCallDelayMs, signal);
        memberRes = await fetchJsonWithRetry(
          `${baseUrl}/api/v1/members/${uscfId}`,
          headers,
          3,
          rateLimitState,
          signal
        );
        apiCallsMade++;
      }
    } else {
      memberRes = await fetchJsonWithRetry(
        `${baseUrl}/api/v1/members/${uscfId}`,
        headers,
        3,
        rateLimitState,
        signal
      );
      apiCallsMade++;
    }

    if (memberRes.status === 429 || memberRes.status === 503) {
      throw new UscfRateLimitError(
        `USCF member lookup failed for ${uscfId} (HTTP ${memberRes.status}).`,
        memberRes.status,
        parseRetryAfterMs(memberRes.headers.get("retry-after"))
      );
    }
    if (!memberRes.ok) {
      throw new Error(
        `USCF member lookup failed for ${uscfId} (HTTP ${memberRes.status}).`
      );
    }
    const memberPayload = (await memberRes.json()) as RawMemberResponse;
    memberOfficial = parseMemberOfficialRating(memberPayload);
  }

  const current: ParsedUscfRating | null = latestSection
    ? {
        rating: latestSection.rating,
        isProvisional: latestSection.isProvisional,
        provisionalGames: latestSection.provisionalGames,
      }
    : (upcomingOfficial ?? activeOfficial ?? memberOfficial);

  // 4. Conditionally fetch monthly Top-100 player report rankings.
  const shouldFetchReports = options?.shouldFetchTopPlayerReports
    ? options.shouldFetchTopPlayerReports(latestSection)
    : includeTopPlayerReports;
  let standings: ParsedUscfStanding[] = [];
  let standingsFetched = false;
  let latestStandingReportDate: string | null = null;
  if (shouldFetchReports) {
    if (!rateLimitState) await sleep(interCallDelayMs, signal);
    const reportsRes = await fetchJsonWithRetry(
      `${baseUrl}/api/v1/members/${uscfId}/top-player-reports?Offset=0&Size=25`,
      headers,
      3,
      rateLimitState,
      signal
    );
    apiCallsMade++;
    if (reportsRes.status === 404) {
      standings = [];
      standingsFetched = true;
    } else if (!reportsRes.ok) {
      console.warn(
        `[uscf-sync] top-player-reports skipped for ${uscfId} (HTTP ${reportsRes.status})`
      );
      standings = [];
      standingsFetched = false;
    } else {
      const reportsPayload =
        (await reportsRes.json()) as RawTopPlayerReportsResponse;
      standings = parseTopPlayerReports(reportsPayload, uscfId, 3);
      standingsFetched = true;

      if (Array.isArray(reportsPayload.items)) {
        for (const rawItem of reportsPayload.items as RawTopPlayerReportItem[]) {
          if (
            rawItem &&
            isIsoDate(rawItem.reportDate) &&
            (latestStandingReportDate === null ||
              rawItem.reportDate > latestStandingReportDate)
          ) {
            latestStandingReportDate = rawItem.reportDate;
          }
        }
      }
      if (latestStandingReportDate === null) {
        for (const s of standings) {
          if (
            latestStandingReportDate === null ||
            s.reportDate > latestStandingReportDate
          ) {
            latestStandingReportDate = s.reportDate;
          }
        }
      }
    }
  }

  return {
    uscfId,
    current,
    latestSectionDate: latestSection?.endDate ?? null,
    activeOfficial,
    upcomingOfficial,
    officialSupplementsFetched,
    standings,
    standingsFetched,
    latestStandingReportDate,
    apiCallsMade,
  };
}

export async function syncUscfRatings(options?: {
  studentId?: number;
  status?: "active" | "inactive";
  executionId?: string;
  trigger?: "schedule" | "manual";
}): Promise<RatingSyncResultDto> {
  const { syncRatings } = await import("./ratings-sync");
  return syncRatings(options);
}
