import { toCents } from "./billing";
import type {
  IncomingPaymentSource,
  PaymentSource,
  PossibleDuplicatePaymentDto,
} from "./types";

export interface MatcherStudent {
  id: number;
  name: string;
  isActive: boolean;
  householdId: number | null;
}

export interface MatcherHousehold {
  id: number;
  parentNames: string[];
}

export interface MatcherHouseholdPayer {
  householdId: number;
  source: IncomingPaymentSource | null;
  payerNameNormalized: string | null;
  payerEmailNormalized: string | null;
}

export interface MatchResult {
  suggestedHouseholdId: number | null;
  matchedStudentIds: number[];
  matchReason: string | null;
}

export function normalizePayerKey(value: string | null | undefined): string | null {
  if (!value) return null;
  const norm = value.trim().replace(/\s+/g, " ").toLowerCase();
  return norm.length > 0 ? norm : null;
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsWholeWord(haystackLower: string, needleLower: string): boolean {
  if (!needleLower) return false;
  const re = new RegExp(`(?<![a-z0-9])${escapeRegex(needleLower)}(?![a-z0-9])`, "i");
  return re.test(haystackLower);
}

const IGNORED_SHORT_LAST_NAMES = new Set([
  "to",
  "of",
  "in",
  "on",
  "at",
  "by",
  "or",
  "an",
  "as",
  "is",
  "no",
  "mr",
  "ms",
  "dr",
  "jr",
  "sr",
  "ii",
  "iv",
]);

function extractNameTokens(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[,./\\_-]+/g, " ")
    .replace(/[^a-z0-9\s]/g, "")
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

function expandParentNameVariants(parentName: string): string[] {
  const variants = [parentName];
  if (/[&/]/.test(parentName)) {
    for (const part of parentName.split(/[&/]/)) {
      const trimmed = part.trim();
      if (trimmed) variants.push(trimmed);
    }
  }
  return variants;
}

function parentNameMatchesPayer(
  parentName: string,
  payerNameNorm: string,
  payerTokens: string[]
): boolean {
  const payerTokenSet = new Set(payerTokens);
  for (const variant of expandParentNameVariants(parentName)) {
    const normParent = normalizePayerKey(variant);
    if (!normParent) continue;
    if (normParent === payerNameNorm) return true;
    if (
      normParent.length >= 3 &&
      (containsWholeWord(payerNameNorm, normParent) ||
        containsWholeWord(normParent, payerNameNorm))
    ) {
      return true;
    }
    const parentTokens = extractNameTokens(variant);
    if (parentTokens.length >= 2 && payerTokens.length >= 2) {
      const parentTokenSet = new Set(parentTokens);
      const allParentInPayer = parentTokens.every((t) => payerTokenSet.has(t));
      const allPayerInParent = payerTokens.every((t) => parentTokenSet.has(t));
      if (allParentInPayer || allPayerInParent) {
        return true;
      }
    }
  }
  return false;
}

function sourceMatches(
  aliasSource: IncomingPaymentSource | null,
  paymentSource: IncomingPaymentSource | null
): boolean {
  if (!aliasSource || !paymentSource) return true;
  return aliasSource === paymentSource;
}

function findMatchedStudentsInMemo(
  memoLower: string,
  pool: MatcherStudent[]
): number[] {
  if (!memoLower) return [];
  const memoMatches = new Set<number>();

  // First pass: full names
  for (const s of pool) {
    const fullLower = normalizePayerKey(s.name) ?? "";
    if (fullLower && containsWholeWord(memoLower, fullLower)) {
      memoMatches.add(s.id);
    }
  }

  // Second pass: unique first names (length >= 3) among pool
  const byFirstName = new Map<string, MatcherStudent[]>();
  for (const s of pool) {
    const first = s.name.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
    if (first.length < 3) continue;
    const list = byFirstName.get(first) ?? [];
    list.push(s);
    byFirstName.set(first, list);
  }
  for (const [first, list] of byFirstName.entries()) {
    if (list.length !== 1) continue;
    if (containsWholeWord(memoLower, first)) {
      memoMatches.add(list[0].id);
    }
  }

  return Array.from(memoMatches);
}

export function matchIncomingPaymentToHousehold(
  parsed: {
    parsedSource: IncomingPaymentSource | null;
    payerName: string | null;
    payerEmail: string | null;
    memo: string | null;
  },
  householdPayers: MatcherHouseholdPayer[],
  households: MatcherHousehold[],
  students: MatcherStudent[]
): MatchResult {
  const householdById = new Map<number, MatcherHousehold>();
  for (const hh of households) {
    householdById.set(hh.id, hh);
  }

  const studentById = new Map<number, MatcherStudent>();
  for (const s of students) {
    studentById.set(s.id, s);
  }

  const activeStudents = students.filter((s) => s.isActive);
  const studentPool = activeStudents.length > 0 ? activeStudents : students;

  const emailNorm = normalizePayerKey(parsed.payerEmail);
  const nameNorm = normalizePayerKey(parsed.payerName);
  const memoLower = normalizePayerKey(parsed.memo) ?? "";
  const memoMatchedStudentIds = findMatchedStudentsInMemo(memoLower, studentPool);

  // 1. Remembered email alias match
  if (emailNorm) {
    const matchedHouseholdIds = Array.from(
      new Set(
        householdPayers
          .filter(
            (p) =>
              p.payerEmailNormalized === emailNorm &&
              sourceMatches(p.source, parsed.parsedSource) &&
              householdById.has(p.householdId)
          )
          .map((p) => p.householdId)
      )
    );
    if (matchedHouseholdIds.length === 1) {
      return {
        suggestedHouseholdId: matchedHouseholdIds[0],
        matchedStudentIds: memoMatchedStudentIds,
        matchReason: "remembered_email",
      };
    }
  }

  // 2. Remembered name alias match
  if (nameNorm) {
    const matchedHouseholdIds = Array.from(
      new Set(
        householdPayers
          .filter(
            (p) =>
              p.payerNameNormalized === nameNorm &&
              sourceMatches(p.source, parsed.parsedSource) &&
              householdById.has(p.householdId)
          )
          .map((p) => p.householdId)
      )
    );
    if (matchedHouseholdIds.length === 1) {
      return {
        suggestedHouseholdId: matchedHouseholdIds[0],
        matchedStudentIds: memoMatchedStudentIds,
        matchReason: "remembered_name",
      };
    }
  }

  // 3. Direct parent name match against households.parentNames
  // (exact, whole-word containment, and token-set match for "Hong, Ming" / "Ming C. Hong")
  if (nameNorm) {
    const exactHouseholdIds = new Set<number>();
    for (const hh of households) {
      for (const pn of hh.parentNames) {
        for (const variant of expandParentNameVariants(pn)) {
          if (normalizePayerKey(variant) === nameNorm) {
            exactHouseholdIds.add(hh.id);
          }
        }
      }
    }
    if (exactHouseholdIds.size === 1) {
      return {
        suggestedHouseholdId: Array.from(exactHouseholdIds)[0],
        matchedStudentIds: memoMatchedStudentIds,
        matchReason: "parent_name_match",
      };
    }

    const payerTokens = extractNameTokens(nameNorm);
    const fuzzyHouseholdIds = new Set<number>();
    for (const hh of households) {
      for (const pn of hh.parentNames) {
        if (parentNameMatchesPayer(pn, nameNorm, payerTokens)) {
          fuzzyHouseholdIds.add(hh.id);
        }
      }
    }
    if (fuzzyHouseholdIds.size === 1) {
      return {
        suggestedHouseholdId: Array.from(fuzzyHouseholdIds)[0],
        matchedStudentIds: memoMatchedStudentIds,
        matchReason: "parent_name_match",
      };
    }
  }

  // 4. Student name(s) in memo -> resolve to household
  if (memoMatchedStudentIds.length > 0) {
    const memoHouseholdIds = Array.from(
      new Set(
        memoMatchedStudentIds
          .map((sid) => studentById.get(sid)?.householdId ?? null)
          .filter((hid): hid is number => hid !== null && householdById.has(hid))
      )
    );
    if (memoHouseholdIds.length === 1) {
      return {
        suggestedHouseholdId: memoHouseholdIds[0],
        matchedStudentIds: memoMatchedStudentIds,
        matchReason:
          memoMatchedStudentIds.length > 1 ? "students_in_memo" : "name_in_memo",
      };
    }
    // Even if unmatched/unassigned, keep returning matchedStudentIds below as hint
  }

  // 5. Unique last name match (first against household parent names, then students; supports 2-letter surnames)
  if (nameNorm) {
    const householdsByLastName = new Map<string, Set<number>>();
    for (const hh of households) {
      for (const pn of hh.parentNames) {
        for (const variant of expandParentNameVariants(pn)) {
          const parts = variant
            .replace(/[,./\\]+/g, " ")
            .trim()
            .split(/\s+/)
            .filter(Boolean);
          if (parts.length < 2) continue;
          const last = parts[parts.length - 1].toLowerCase();
          if (last.length < 2 || IGNORED_SHORT_LAST_NAMES.has(last)) continue;
          const set = householdsByLastName.get(last) ?? new Set<number>();
          set.add(hh.id);
          householdsByLastName.set(last, set);
        }
      }
    }
    const parentLastMatches = new Set<number>();
    for (const [last, set] of householdsByLastName.entries()) {
      if (set.size === 1 && containsWholeWord(nameNorm, last)) {
        parentLastMatches.add(Array.from(set)[0]);
      }
    }
    if (parentLastMatches.size === 1) {
      return {
        suggestedHouseholdId: Array.from(parentLastMatches)[0],
        matchedStudentIds: memoMatchedStudentIds,
        matchReason: "last_name_match",
      };
    }

    const studentHouseholdsByLast = new Map<string, Set<number>>();
    for (const s of studentPool) {
      if (s.householdId === null || !householdById.has(s.householdId)) continue;
      const parts = s.name
        .replace(/[,./\\]+/g, " ")
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      if (parts.length < 2) continue;
      const last = parts[parts.length - 1].toLowerCase();
      if (last.length < 2 || IGNORED_SHORT_LAST_NAMES.has(last)) continue;
      const set = studentHouseholdsByLast.get(last) ?? new Set<number>();
      set.add(s.householdId);
      studentHouseholdsByLast.set(last, set);
    }
    const studentLastMatches = new Set<number>();
    for (const [last, set] of studentHouseholdsByLast.entries()) {
      if (set.size === 1 && containsWholeWord(nameNorm, last)) {
        studentLastMatches.add(Array.from(set)[0]);
      }
    }
    if (studentLastMatches.size === 1) {
      return {
        suggestedHouseholdId: Array.from(studentLastMatches)[0],
        matchedStudentIds: memoMatchedStudentIds,
        matchReason: "last_name_match",
      };
    }
  }

  return {
    suggestedHouseholdId: null,
    matchedStudentIds: memoMatchedStudentIds,
    matchReason: null,
  };
}

export interface DuplicateCandidatePayment {
  id: number;
  householdId: number;
  householdLabel: string;
  payerName: string | null;
  amount: number;
  source: PaymentSource;
  datetime: Date | string;
}

const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;

export function findPossibleDuplicatePayment(
  incoming: {
    amount: number | null;
    parsedSource: IncomingPaymentSource | null;
    paymentDatetime: Date | string | null;
    suggestedHouseholdId: number | null;
  },
  existingPayments: DuplicateCandidatePayment[]
): PossibleDuplicatePaymentDto | null {
  if (incoming.amount === null || !Number.isFinite(incoming.amount)) {
    return null;
  }
  const targetCents = toCents(incoming.amount);
  const targetMs = incoming.paymentDatetime
    ? new Date(incoming.paymentDatetime).getTime()
    : NaN;
  if (Number.isNaN(targetMs)) {
    return null;
  }

  let best: DuplicateCandidatePayment | null = null;
  let bestDiff = Infinity;

  for (const p of existingPayments) {
    if (toCents(p.amount) !== targetCents) continue;
    const pMs = new Date(p.datetime).getTime();
    if (Number.isNaN(pMs)) continue;
    const diff = Math.abs(pMs - targetMs);
    if (diff > THREE_DAYS_MS) continue;

    const householdMatches =
      incoming.suggestedHouseholdId !== null &&
      p.householdId === incoming.suggestedHouseholdId;
    const sourceMatchesFlag =
      incoming.parsedSource !== null && p.source === incoming.parsedSource;

    if (!householdMatches && !sourceMatchesFlag) continue;
    if (diff < bestDiff) {
      bestDiff = diff;
      best = p;
    }
  }

  if (!best) return null;
  return {
    paymentId: best.id,
    householdId: best.householdId,
    householdLabel: best.householdLabel,
    payerName: best.payerName,
    amount: best.amount,
    source: best.source,
    datetime: new Date(best.datetime).toISOString(),
  };
}
