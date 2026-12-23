import { normalizeChessComUsername } from "./chesscom-sync";
import type { StudentGender } from "./types";
import { studentInputSchema } from "./validation";

export interface ParsedStudentRecord {
  rowNumber: number;
  name: string;
  rawName: string;
  gender: StudentGender;
  classCodes: string[];
  uscfId: string | null;
  chessComId: string | null;
  startDate: string | null;
  birthday: string | null;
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

export interface ParseRankSheetResult {
  records: ParsedStudentRecord[];
  warnings: SheetImportWarning[];
  errors: SheetImportError[];
  stoppedAtEndRow: number | null;
}

const LEADING_CLASS_CODES_REGEX = /^((?:(?:[EGMS]\d+\??|S|O|ON|A)\s+)+)/;
const TRAILING_DATE_NOTE_REGEX = /\s+\d{1,2}\/\d{1,2}(?:,\s*\d{1,2})*$/;
const USCF_ID_REGEX = /^\d{5,12}$/;
const FIRST_MDY_DATE_REGEX = /(\d{1,2})\/(\d{1,2})\/(\d{4})/;
const EXACT_MDY_DATE_REGEX = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

function toCellString(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

function collapseWhitespace(value: string): string {
  return value.trim().replace(/\s+/g, " ");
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

  let classCodes: string[] = [];
  let remainder = collapsed;

  const prefixMatch = remainder.match(LEADING_CLASS_CODES_REGEX);
  if (prefixMatch) {
    classCodes = prefixMatch[1].trim().split(/\s+/).filter(Boolean);
    remainder = remainder.slice(prefixMatch[0].length).trim();
  }

  const trailingMatch = remainder.match(TRAILING_DATE_NOTE_REGEX);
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
  }

  let formattedName = remainder;
  const commaIndex = remainder.indexOf(",");
  if (commaIndex !== -1) {
    const last = remainder.slice(0, commaIndex).trim();
    const first = remainder.slice(commaIndex + 1).trim();
    formattedName = collapseWhitespace(`${first} ${last}`);
  } else {
    formattedName = collapseWhitespace(remainder);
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

function parseChessComId(
  rawValue: string,
  rowNumber: number,
  warnings: SheetImportWarning[],
  errors: SheetImportError[]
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
      errors.push({
        rowNumber,
        field: "chessComId",
        raw: rawValue,
        message: `Invalid chess.com username "${trimmed}".`,
      });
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
    errors.push({
      rowNumber,
      field: "chessComId",
      raw: rawValue,
      message:
        err instanceof Error
          ? err.message
          : `Invalid chess.com username "${candidate}".`,
    });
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
  errors: SheetImportError[]
): string | null {
  const trimmed = rawValue.trim();
  if (!trimmed) return null;

  const match = trimmed.match(EXACT_MDY_DATE_REGEX);
  if (!match) {
    errors.push({
      rowNumber,
      field: "birthday",
      raw: rawValue,
      message: `DOB "${trimmed}" must use M/D/YYYY format.`,
    });
    return null;
  }

  const iso = parseCalendarMdyToIso(match[1], match[2], match[3]);
  if (!iso) {
    errors.push({
      rowNumber,
      field: "birthday",
      raw: rawValue,
      message: `Invalid calendar date "${trimmed}" in DOB.`,
    });
    return null;
  }

  return iso;
}

export function parseRankSheetRows(rows: unknown[][]): ParseRankSheetResult {
  const records: ParsedStudentRecord[] = [];
  const warnings: SheetImportWarning[] = [];
  const errors: SheetImportError[] = [];
  let stoppedAtEndRow: number | null = null;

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

    const hasAnyValue = rawRow.some((cell) => toCellString(cell).trim() !== "");
    if (!hasAnyValue) {
      continue;
    }

    const rawName = toCellString(rawRow[0]);
    const rawGender = toCellString(rawRow[12]);
    const rawChessCom = toCellString(rawRow[14]);
    const rawStartDate = toCellString(rawRow[21]);
    const rawBirthday = toCellString(rawRow[24]);

    const { name, classCodes } = parseStudentName(
      rawName,
      rowNumber,
      warnings,
      errors
    );
    const gender = parseGender(rawGender);
    const uscfId = parseUscfId(rawUscf, rowNumber, errors);
    const chessComId = parseChessComId(rawChessCom, rowNumber, warnings, errors);
    const startDate = parseStartDate(rawStartDate, rowNumber, warnings, errors);
    const birthday = parseBirthday(rawBirthday, rowNumber, errors);

    const validated = studentInputSchema.safeParse({
      name,
      gender,
      uscfId,
      chessComId,
      startDate,
      birthday,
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
      continue;
    }

    records.push({
      rowNumber,
      name: validated.data.name,
      rawName: rawName.trim(),
      gender: validated.data.gender ?? gender,
      classCodes,
      uscfId: validated.data.uscfId ?? null,
      chessComId: validated.data.chessComId ?? null,
      startDate: validated.data.startDate ?? null,
      birthday: validated.data.birthday ?? null,
    });
  }

  return {
    records,
    warnings,
    errors,
    stoppedAtEndRow,
  };
}
