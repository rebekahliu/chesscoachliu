const DEFAULT_CHESSCOM_API_BASE_URL = "https://api.chess.com";
const DEFAULT_CHESSCOM_USER_AGENT =
  "chesscoachliu/1.0 (https://github.com/rebekahliu/chesscoachliu)";
const REQUEST_TIMEOUT_MS = 10_000;

export interface ChessComRapidResult {
  username: string;
  rapidRating: number | null;
}

function getApiBaseUrl(): string {
  return (
    process.env.CHESSCOM_API_BASE_URL?.trim() || DEFAULT_CHESSCOM_API_BASE_URL
  ).replace(/\/+$/, "");
}

function getUserAgent(): string {
  return (
    process.env.CHESSCOM_USER_AGENT?.trim() || DEFAULT_CHESSCOM_USER_AGENT
  );
}

export function normalizeChessComUsername(raw: string): string {
  const trimmed = raw.trim();
  const normalized = (
    trimmed.startsWith("@") ? trimmed.slice(1) : trimmed
  ).toLowerCase();
  if (!/^[a-z0-9_-]{3,25}$/.test(normalized)) {
    throw new Error(`Invalid chess.com username "${trimmed}".`);
  }
  return normalized;
}

export function parseChessComRapidRating(payload: unknown): number | null {
  const rating = (
    payload as { chess_rapid?: { last?: { rating?: unknown } } } | null
  )?.chess_rapid?.last?.rating;

  if (typeof rating === "number" && Number.isFinite(rating) && rating > 0) {
    return Math.round(rating);
  }
  return null;
}

export async function fetchChessComRapidRating(
  rawUsername: string
): Promise<ChessComRapidResult> {
  const username = normalizeChessComUsername(rawUsername);
  const url = `${getApiBaseUrl()}/pub/player/${encodeURIComponent(username)}/stats`;

  const res = await fetch(url, {
    method: "GET",
    headers: {
      Accept: "application/json",
      "User-Agent": getUserAgent(),
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    cache: "no-store",
  });

  if (res.status === 404) {
    throw new Error(`chess.com user "${username}" not found (HTTP 404).`);
  }
  if (!res.ok) {
    throw new Error(
      `chess.com stats lookup failed for "${username}" (HTTP ${res.status}).`
    );
  }

  const payload = (await res.json()) as unknown;
  return {
    username,
    rapidRating: parseChessComRapidRating(payload),
  };
}
