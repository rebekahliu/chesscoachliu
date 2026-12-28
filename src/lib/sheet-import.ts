import { normalizeChessComUsername } from "./chesscom-sync";
import type { StudentGender } from "./types";
import { studentInputSchema } from "./validation";

export interface ParsedStudentRecord {
  rowNumber: number;
  name: string;
  rawName: string;
  isActive: boolean;
  gender: StudentGender;
  classCodes: string[];
  uscfId: string | null;
  chessComId: string | null;
  startDate: string | null;
  startingRating: number | null;
  birthday: string | null;
  grade: string | null;
  city: string | null;
}

export interface SheetImportWarning {
  rowNumber: number;
  field: string;
  raw: string;
  resolved: string | null;
  message: string;
}

export interface SheetImportError {
  rowNumber: number;
  field: string;
  raw: string;
  message: string;
}

export interface ParseRankSheetOptions {
  includeActive?: boolean;
  inactiveRowRange?: { startRow: number; endRow: number } | null;
}

export interface ParseRankSheetResult {
  records: ParsedStudentRecord[];
  warnings: SheetImportWarning[];
  errors: SheetImportError[];
  stoppedAtEndRow: number | null;
  deduplicatedInactiveCount: number;
  skippedActiveOverlapCount: number;
}

const LEADING_TOKEN_REGEX =
  /^(?:\??[EGMSTOA]\??(?:\d+\??|NEW)|(?:\??[EGMSTOA]\?)|\?[EGMSTOA]|S\??|O\??|ON\??|A|\?|\d{1,2})\s+/;
const LEADING_GLUED_G_QUESTION_REGEX = /^G\?(?=[A-Z])/;
const TRAILING_NOTE_REGEXES: RegExp[] = [
  /\s+\$\d+.*$/i,
  /\s+(?:after\s+\d{1,2}\/\d{1,2}|the end of \w+|June|July|Aug|Sept|Oct|Nov|Dec|\?)$/i,
  /\s+-?\d{1,2}\/\d{0,2}(?:-\d{1,2}\/\d{1,2}|-\d{1,2}|-|,\s*\d{1,2})*(?:\s+back)?$/i,
  /\s+\d{1,2}-\d{1,2}\/\d{1,2}$/i,
];
const PERIOD_NAME_REGEX = /^([A-Za-z]+)\.\s+([A-Za-z]+)$/;
const USCF_ID_REGEX = /^\d{5,12}$/;
const INTEGER_REGEX = /^\d+$/;
const FIRST_MDY_DATE_REGEX = /(\d{1,2})\/(\d{1,2})\/(\d{4})/;
const EXACT_MDY_DATE_REGEX = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const EXACT_YMD_SLASH_DATE_REGEX = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/;

function toCellString(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

function collapseWhitespace(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function toTitleCase(value: string): string {
  return value
    .toLowerCase()
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function parseCalendarMdyToIso(
  monthStr: string,
  dayStr: string,
  yearStr: string
): string | null {
  const month = Number(monthStr);
  const day = Number(dayStr);
  const year = Number(yearStr);
  if (
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    !Number.isInteger(year)
  ) {
    return null;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return `${year}-${mm}-${dd}`;
}

function parseStudentName(
  rawValue: string,
  rowNumber: number,
  warnings: SheetImportWarning[],
  errors: SheetImportError[]
): { name: string; classCodes: string[] } {
  const collapsed = collapseWhitespace(rawValue);
  if (!collapsed) {
    errors.push({
      rowNumber,
      field: "name",
      raw: rawValue,
      message: "Student name is empty.",
    });
    return { name: "", classCodes: [] };
  }

  const classCodes: string[] = [];
  let remainder = collapsed;

  while (true) {
    const tokenMatch = remainder.match(LEADING_TOKEN_REGEX);
    if (tokenMatch) {
      const token = tokenMatch[0].trim();
      if (token) classCodes.push(token);
      remainder = remainder.slice(tokenMatch[0].length).trim();
      continue;
    }
    const gluedMatch = remainder.match(LEADING_GLUED_G_QUESTION_REGEX);
    if (gluedMatch) {
      const token = gluedMatch[0].trim();
      if (token) classCodes.push(token);
      remainder = remainder.slice(gluedMatch[0].length).trim();
      continue;
    }
    break;
  }

  let strippedAnyTrailing = true;
  while (strippedAnyTrailing) {
    strippedAnyTrailing = false;
    for (const regex of TRAILING_NOTE_REGEXES) {
      const trailingMatch = remainder.match(regex);
      if (trailingMatch) {
        const cleaned = remainder.slice(0, -trailingMatch[0].length).trim();
        warnings.push({
          rowNumber,
          field: "name",
          raw: collapsed,
          resolved: cleaned,
          message: `Stripped trailing note "${trailingMatch[0].trim()}" from student name.`,
        });
        remainder = cleaned;
        strippedAnyTrailing = true;
        break;
      }
    }
  }

  let formattedName = remainder;
  const commaIndex = remainder.indexOf(",");
  if (commaIndex !== -1) {
    const last = remainder.slice(0, commaIndex).trim();
    const first = remainder.slice(commaIndex + 1).trim();
    formattedName = collapseWhitespace(`${first} ${last}`);
  } else {
    const periodMatch = remainder.match(PERIOD_NAME_REGEX);
    if (periodMatch) {
      formattedName = collapseWhitespace(`${periodMatch[2]} ${periodMatch[1]}`);
      warnings.push({
        rowNumber,
        field: "name",
        raw: collapsed,
        resolved: formattedName,
        message: `Normalized period-separated name "${remainder}" to "${formattedName}".`,
      });
    } else if (remainder === remainder.toUpperCase() && /[A-Z]/.test(remainder)) {
      formattedName = toTitleCase(collapseWhitespace(remainder));
      warnings.push({
        rowNumber,
        field: "name",
        raw: collapsed,
        resolved: formattedName,
        message: `Normalized uppercase name "${remainder}" to "${formattedName}".`,
      });
    } else {
      formattedName = collapseWhitespace(remainder);
    }
  }

  if (!formattedName) {
    errors.push({
      rowNumber,
      field: "name",
      raw: rawValue,
      message: "Student name became empty after removing prefixes and notes.",
    });
  }

  return { name: formattedName, classCodes };
}

function parseGender(rawValue: string): StudentGender {
  return rawValue.trim() === "1" ? "female" : "male";
}

function parseUscfId(
  rawValue: string,
  rowNumber: number,
  errors: SheetImportError[]
): string | null {
  const trimmed = rawValue.trim();
  if (!trimmed) return null;
  if (!USCF_ID_REGEX.test(trimmed)) {
    errors.push({
      rowNumber,
      field: "uscfId",
      raw: rawValue,
      message: `Invalid USCF ID "${trimmed}" (expected 5–12 digits).`,
    });
    return null;
  }
  return trimmed;
}

function parseStartingRating(
  rawValue: string,
  rowNumber: number,
  warnings: SheetImportWarning[]
): number | null {
  const trimmed = rawValue.trim();
  if (!trimmed) return null;
  if (!INTEGER_REGEX.test(trimmed)) {
    warnings.push({
      rowNumber,
      field: "startingRating",
      raw: rawValue,
      resolved: null,
      message: `Ignoring non-numeric starting rating "${trimmed}".`,
    });
    return null;
  }
  const rating = Number(trimmed);
  if (!Number.isSafeInteger(rating) || rating < 100 || rating > 3500) {
    warnings.push({
      rowNumber,
      field: "startingRating",
      raw: rawValue,
      resolved: null,
      message: `Ignoring out-of-range starting rating "${trimmed}" (expected 100–3500).`,
    });
    return null;
  }
  return rating;
}

function parseChessComId(
  rawValue: string,
  rowNumber: number,
  warnings: SheetImportWarning[],
  errors: SheetImportError[],
  options?: { lenient?: boolean }
): string | null {
  const trimmed = rawValue.trim();
  if (!trimmed) return null;

  let candidate = trimmed;
  if (trimmed.includes("/")) {
    const parts = trimmed
      .split("/")
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.length === 0) {
      const message = `Invalid chess.com username "${trimmed}".`;
      if (options?.lenient) {
        warnings.push({
          rowNumber,
          field: "chessComId",
          raw: rawValue,
          resolved: null,
          message: `Ignoring invalid chess.com username "${trimmed}".`,
        });
      } else {
        errors.push({ rowNumber, field: "chessComId", raw: rawValue, message });
      }
      return null;
    }
    candidate = parts[parts.length - 1];
    warnings.push({
      rowNumber,
      field: "chessComId",
      raw: trimmed,
      resolved: candidate,
      message: `Multiple chess.com usernames found; selected last username "${candidate}".`,
    });
  }

  try {
    normalizeChessComUsername(candidate);
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : `Invalid chess.com username "${candidate}".`;
    if (options?.lenient) {
      warnings.push({
        rowNumber,
        field: "chessComId",
        raw: rawValue,
        resolved: null,
        message: `Ignoring invalid chess.com username "${candidate}": ${message}`,
      });
    } else {
      errors.push({ rowNumber, field: "chessComId", raw: rawValue, message });
    }
    return null;
  }

  return candidate;
}

function parseStartDate(
  rawValue: string,
  rowNumber: number,
  warnings: SheetImportWarning[],
  errors: SheetImportError[]
): string | null {
  const trimmed = rawValue.trim();
  if (!trimmed) return null;

  const match = trimmed.match(FIRST_MDY_DATE_REGEX);
  if (!match) {
    errors.push({
      rowNumber,
      field: "startDate",
      raw: rawValue,
      message: `No valid M/D/YYYY date found in Starting Date "${trimmed}".`,
    });
    return null;
  }

  const iso = parseCalendarMdyToIso(match[1], match[2], match[3]);
  if (!iso) {
    errors.push({
      rowNumber,
      field: "startDate",
      raw: rawValue,
      message: `Invalid calendar date "${match[0]}" in Starting Date "${trimmed}".`,
    });
    return null;
  }

  if (trimmed !== match[0]) {
    warnings.push({
      rowNumber,
      field: "startDate",
      raw: trimmed,
      resolved: iso,
      message: `Annotated Starting Date; extracted original date ${iso} from "${trimmed}".`,
    });
  }

  return iso;
}

function parseBirthday(
  rawValue: string,
  rowNumber: number,
  warnings: SheetImportWarning[],
  errors: SheetImportError[],
  options?: { lenient?: boolean }
): string | null {
  const trimmed = rawValue.trim();
  if (!trimmed) return null;

  const mdyMatch = trimmed.match(EXACT_MDY_DATE_REGEX);
  if (mdyMatch) {
    const iso = parseCalendarMdyToIso(mdyMatch[1], mdyMatch[2], mdyMatch[3]);
    if (!iso) {
      const message = `Invalid calendar date "${trimmed}" in DOB.`;
      if (options?.lenient) {
        warnings.push({
          rowNumber,
          field: "birthday",
          raw: rawValue,
          resolved: null,
          message: `Ignoring invalid DOB "${trimmed}".`,
        });
      } else {
        errors.push({ rowNumber, field: "birthday", raw: rawValue, message });
      }
      return null;
    }
    return iso;
  }

  const ymdMatch = trimmed.match(EXACT_YMD_SLASH_DATE_REGEX);
  if (ymdMatch) {
    const iso = parseCalendarMdyToIso(ymdMatch[2], ymdMatch[3], ymdMatch[1]);
    if (iso) {
      warnings.push({
        rowNumber,
        field: "birthday",
        raw: trimmed,
        resolved: iso,
        message: `Normalized YYYY/M/D DOB "${trimmed}" to ${iso}.`,
      });
      return iso;
    }
  }

  if (options?.lenient) {
    warnings.push({
      rowNumber,
      field: "birthday",
      raw: rawValue,
      resolved: null,
      message: `Ignoring malformed or partial DOB "${trimmed}".`,
    });
    return null;
  }

  errors.push({
    rowNumber,
    field: "birthday",
    raw: rawValue,
    message: `DOB "${trimmed}" must use M/D/YYYY format.`,
  });
  return null;
}

function parseGrade(
  rawValue: string,
  rowNumber: number,
  warnings: SheetImportWarning[]
): string | null {
  const trimmed = collapseWhitespace(rawValue);
  if (!trimmed) return null;
  if (trimmed.toUpperCase() === "P") {
    return "Pre-K";
  }
  if (INTEGER_REGEX.test(trimmed) && Number(trimmed) > 12) {
    warnings.push({
      rowNumber,
      field: "grade",
      raw: rawValue,
      resolved: null,
      message: `Ignoring out-of-range grade "${trimmed}".`,
    });
    return null;
  }
  if (trimmed.length > 30) {
    warnings.push({
      rowNumber,
      field: "grade",
      raw: rawValue,
      resolved: null,
      message: `Ignoring grade exceeding 30 characters: "${trimmed}".`,
    });
    return null;
  }
  return trimmed;
}

function parseCity(rawValue: string): string | null {
  const collapsed = collapseWhitespace(rawValue);
  if (!collapsed) return null;
  return collapsed.slice(0, 80);
}

function parseSingleRow(
  rawRow: unknown[],
  rowNumber: number,
  isActive: boolean,
  warnings: SheetImportWarning[],
  errors: SheetImportError[]
): ParsedStudentRecord | null {
  const hasAnyValue = rawRow.some((cell) => toCellString(cell).trim() !== "");
  if (!hasAnyValue) {
    return null;
  }

  const lenient = !isActive;
  const rawName = toCellString(rawRow[0]);
  const rawStartingRating = toCellString(rawRow[2]);
  const rawUscf = toCellString(rawRow[5]);
  const rawGender = toCellString(rawRow[12]);
  const rawChessCom = toCellString(rawRow[14]);
  const rawStartDate = toCellString(rawRow[21]);
  const rawGrade = toCellString(rawRow[23]);
  const rawBirthday = toCellString(rawRow[24]);
  const rawCity = toCellString(rawRow[26]);

  const { name, classCodes } = parseStudentName(
    rawName,
    rowNumber,
    warnings,
    errors
  );
  const gender = parseGender(rawGender);
  const uscfId = parseUscfId(rawUscf, rowNumber, errors);
  const startingRating = parseStartingRating(
    rawStartingRating,
    rowNumber,
    warnings
  );
  const chessComId = parseChessComId(rawChessCom, rowNumber, warnings, errors, {
    lenient,
  });
  const startDate = parseStartDate(rawStartDate, rowNumber, warnings, errors);
  const birthday = parseBirthday(rawBirthday, rowNumber, warnings, errors, {
    lenient,
  });
  const grade = parseGrade(rawGrade, rowNumber, warnings);
  const city = parseCity(rawCity);

  const validated = studentInputSchema.safeParse({
    name,
    gender,
    isActive,
    uscfId,
    chessComId,
    startDate,
    startingRating,
    birthday,
    grade,
    city,
    classIds: [],
  });

  if (!validated.success) {
    for (const issue of validated.error.issues) {
      errors.push({
        rowNumber,
        field: issue.path.join(".") || "row",
        raw: rawName,
        message: issue.message,
      });
    }
    return null;
  }

  return {
    rowNumber,
    name: validated.data.name,
    rawName: rawName.trim(),
    isActive,
    gender: validated.data.gender ?? gender,
    classCodes,
    uscfId: validated.data.uscfId ?? null,
    chessComId: validated.data.chessComId ?? null,
    startDate: validated.data.startDate ?? null,
    startingRating: validated.data.startingRating ?? null,
    birthday: validated.data.birthday ?? null,
    grade: validated.data.grade ?? null,
    city: validated.data.city ?? null,
  };
}

function hasConflictingUscf(
  a: ParsedStudentRecord,
  b: ParsedStudentRecord
): boolean {
  return Boolean(a.uscfId && b.uscfId && a.uscfId !== b.uscfId);
}

function matchesActiveStudent(
  active: ParsedStudentRecord,
  inactive: ParsedStudentRecord
): boolean {
  if (active.uscfId && inactive.uscfId) {
    return active.uscfId === inactive.uscfId;
  }
  if (hasConflictingUscf(active, inactive)) {
    return false;
  }
  return (
    active.birthday !== null &&
    inactive.birthday !== null &&
    active.name.toLowerCase() === inactive.name.toLowerCase() &&
    active.birthday === inactive.birthday
  );
}

function matchesInactiveStudent(
  existing: ParsedStudentRecord,
  candidate: ParsedStudentRecord
): boolean {
  if (existing.uscfId && candidate.uscfId) {
    return existing.uscfId === candidate.uscfId;
  }
  if (hasConflictingUscf(existing, candidate)) {
    return false;
  }
  if (existing.name.toLowerCase() !== candidate.name.toLowerCase()) {
    return false;
  }
  if (existing.birthday !== null && candidate.birthday !== null) {
    return existing.birthday === candidate.birthday;
  }
  return true;
}

function mergeInactiveRecords(
  existing: ParsedStudentRecord,
  candidate: ParsedStudentRecord,
  warnings: SheetImportWarning[]
): void {
  const prevStartDate = existing.startDate;
  const nextStartDate = candidate.startDate;

  if (existing.startingRating === null && candidate.startingRating !== null) {
    existing.startingRating = candidate.startingRating;
  } else if (
    existing.startingRating !== null &&
    candidate.startingRating !== null &&
    existing.startingRating !== candidate.startingRating
  ) {
    let resolved: number;
    let reason: string;
    if (prevStartDate && nextStartDate && nextStartDate < prevStartDate) {
      resolved = candidate.startingRating;
      reason = `earlier startDate ${nextStartDate} (vs ${prevStartDate})`;
    } else if (
      prevStartDate &&
      nextStartDate &&
      prevStartDate < nextStartDate
    ) {
      resolved = existing.startingRating;
      reason = `earlier startDate ${prevStartDate} (vs ${nextStartDate})`;
    } else {
      resolved = Math.min(existing.startingRating, candidate.startingRating);
      reason = "lower starting rating (matching or missing startDate)";
    }
    warnings.push({
      rowNumber: candidate.rowNumber,
      field: "startingRating",
      raw: `${existing.startingRating} vs ${candidate.startingRating}`,
      resolved: String(resolved),
      message: `Duplicate inactive student "${existing.name}" (R${existing.rowNumber} & R${candidate.rowNumber}) has conflicting starting ratings; kept ${resolved} (${reason}).`,
    });
    existing.startingRating = resolved;
  }

  if (
    candidate.startDate !== null &&
    (existing.startDate === null || candidate.startDate < existing.startDate)
  ) {
    existing.startDate = candidate.startDate;
  }

  if (!existing.uscfId && candidate.uscfId) {
    existing.uscfId = candidate.uscfId;
  }
  if (!existing.chessComId && candidate.chessComId) {
    existing.chessComId = candidate.chessComId;
  }
  if (!existing.birthday && candidate.birthday) {
    existing.birthday = candidate.birthday;
  }
  if (!existing.grade && candidate.grade) {
    existing.grade = candidate.grade;
  }
  if (!existing.city && candidate.city) {
    existing.city = candidate.city;
  }
  if (candidate.gender === "female") {
    existing.gender = "female";
  }
}

export function parseRankSheetRows(
  rows: unknown[][],
  options?: ParseRankSheetOptions
): ParseRankSheetResult {
  const includeActive = options?.includeActive ?? true;
  const inactiveRowRange = options?.inactiveRowRange ?? null;

  const activeRecords: ParsedStudentRecord[] = [];
  const warnings: SheetImportWarning[] = [];
  const errors: SheetImportError[] = [];
  let stoppedAtEndRow: number | null = null;
  let deduplicatedInactiveCount = 0;
  let skippedActiveOverlapCount = 0;

  if (includeActive) {
    for (let i = 1; i < rows.length; i++) {
      const rawRow = rows[i];
      if (!Array.isArray(rawRow)) {
        continue;
      }

      const rowNumber = i + 1;
      const rawUscf = toCellString(rawRow[5]);
      if (rawUscf.trim().toUpperCase() === "END") {
        stoppedAtEndRow = rowNumber;
        break;
      }

      const record = parseSingleRow(rawRow, rowNumber, true, warnings, errors);
      if (record) {
        activeRecords.push(record);
      }
    }
  }

  const inactiveRecords: ParsedStudentRecord[] = [];

  if (inactiveRowRange) {
    const startIdx = Math.max(1, inactiveRowRange.startRow - 1);
    const endIdx = Math.min(rows.length - 1, inactiveRowRange.endRow - 1);

    for (let i = startIdx; i <= endIdx; i++) {
      const rawRow = rows[i];
      if (!Array.isArray(rawRow)) {
        continue;
      }

      const rowNumber = i + 1;
      const candidate = parseSingleRow(
        rawRow,
        rowNumber,
        false,
        warnings,
        errors
      );
      if (!candidate) {
        continue;
      }

      const activeMatch = activeRecords.find((a) =>
        matchesActiveStudent(a, candidate)
      );
      if (activeMatch) {
        skippedActiveOverlapCount++;
        if (
          activeMatch.startingRating === null &&
          candidate.startingRating !== null
        ) {
          activeMatch.startingRating = candidate.startingRating;
          warnings.push({
            rowNumber,
            field: "startingRating",
            raw: String(candidate.startingRating),
            resolved: String(candidate.startingRating),
            message: `Skipped inactive R${rowNumber} "${candidate.name}" (matches active R${activeMatch.rowNumber} "${activeMatch.name}"); backfilled active starting rating ${candidate.startingRating}.`,
          });
        } else {
          warnings.push({
            rowNumber,
            field: "overlap",
            raw: candidate.rawName,
            resolved: activeMatch.name,
            message: `Skipped inactive R${rowNumber} "${candidate.name}" because it matches active R${activeMatch.rowNumber} "${activeMatch.name}".`,
          });
        }
        continue;
      }

      const existingInactive = inactiveRecords.find((existing) =>
        matchesInactiveStudent(existing, candidate)
      );
      if (existingInactive) {
        deduplicatedInactiveCount++;
        mergeInactiveRecords(existingInactive, candidate, warnings);
        continue;
      }

      inactiveRecords.push(candidate);
    }
  }

  return {
    records: [...activeRecords, ...inactiveRecords],
    warnings,
    errors,
    stoppedAtEndRow,
    deduplicatedInactiveCount,
    skippedActiveOverlapCount,
  };
}
