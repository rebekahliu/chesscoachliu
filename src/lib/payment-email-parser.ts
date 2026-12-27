import { pacificDateTimeToIso } from "./pacific-time";
import type {
  IncomingPaymentParseStatus,
  IncomingPaymentSource,
} from "./types";

export interface ParsePaymentEmailInput {
  from?: string | null;
  subject?: string | null;
  text?: string | null;
  html?: string | null;
  receivedAt?: string | Date | null;
}

export interface ParsedPaymentEmail {
  parsedSource: IncomingPaymentSource | null;
  parseStatus: IncomingPaymentParseStatus;
  amount: number | null;
  paymentDatetime: Date;
  payerName: string | null;
  payerEmail: string | null;
  memo: string | null;
  transactionRef: string | null;
  rawSubject: string | null;
  rawFrom: string | null;
  rawText: string;
}

const MAX_RAW_TEXT_LEN = 12_000;

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function normalizeWhitespace(input: string): string {
  return input
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\u00a0\u202f\u2007]/g, " ");
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, code) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 && n < 0x110000
        ? String.fromCodePoint(n)
        : " ";
    });
}

function htmlToPlainText(html: string): string {
  const withoutScripts = html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  const withBreaks = withoutScripts
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|section|table)>/gi, "\n")
    .replace(/<\/td>/gi, " ");
  const stripped = withBreaks.replace(/<[^>]+>/g, "");
  return normalizeWhitespace(decodeHtmlEntities(stripped))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function stripMarkdownWrappers(value: string): string {
  let out = value.trim();
  while (
    (out.startsWith("*") && out.endsWith("*") && out.length > 2) ||
    (out.startsWith("_") && out.endsWith("_") && out.length > 2)
  ) {
    out = out.slice(1, -1).trim();
  }
  return out.replace(/\s+/g, " ").trim();
}

function stripForwardPrefixes(subject: string): string {
  let out = normalizeWhitespace(subject).trim();
  let prev = "";
  while (out !== prev) {
    prev = out;
    out = out.replace(/^(?:fwd|fw|re)\s*:\s*/i, "").trim();
  }
  return out;
}

function parseAmountString(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[$,\s]/g, "").replace(/USD$/i, "");
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0 || n > 1_000_000) return null;
  return Math.round(n * 100) / 100;
}

function isoDateMiddayPacific(year: number, month: number, day: number): Date | null {
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const isoDate = `${year}-${pad2(month)}-${pad2(day)}`;
  try {
    return new Date(pacificDateTimeToIso(isoDate, "12:00"));
  } catch {
    return null;
  }
}

function parseHumanDate(raw: string | undefined | null): Date | null {
  if (!raw) return null;
  const cleaned = stripMarkdownWrappers(raw).replace(/\s+at\s+/i, " ");

  // MM/DD/YYYY (e.g., Wells Fargo "12/22/2026")
  const slashMatch = cleaned.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
  if (slashMatch) {
    return isoDateMiddayPacific(
      Number(slashMatch[3]),
      Number(slashMatch[1]),
      Number(slashMatch[2])
    );
  }

  // YYYY-MM-DD
  const isoMatch = cleaned.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (isoMatch) {
    return isoDateMiddayPacific(
      Number(isoMatch[1]),
      Number(isoMatch[2]),
      Number(isoMatch[3])
    );
  }

  // "December 23, 2026" or "Dec 23, 2026"
  const wordMatch = cleaned.match(
    /\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/
  );
  if (wordMatch) {
    const month = MONTH_MAP[wordMatch[1].toLowerCase()];
    if (month) {
      return isoDateMiddayPacific(
        Number(wordMatch[3]),
        month,
        Number(wordMatch[2])
      );
    }
  }

  const parsedMs = Date.parse(cleaned);
  if (!Number.isNaN(parsedMs)) {
    return new Date(parsedMs);
  }
  return null;
}

interface UnwrappedEmail {
  innerText: string;
  innerSubject: string | null;
  innerFrom: string | null;
  innerDate: Date | null;
}

/**
 * Unwraps single or chained Gmail ("---------- Forwarded message ---------") and
 * Yahoo Mail ("Begin forwarded message:" / "On ..., Sender <email> wrote:") forwards.
 */
function unwrapForwardedContent(
  rawText: string,
  outerSubject: string | null,
  outerFrom: string | null
): UnwrappedEmail {
  let working = normalizeWhitespace(rawText);
  let innerSubject = outerSubject ? stripForwardPrefixes(outerSubject) : null;
  let innerFrom = outerFrom ?? null;
  let innerDate: Date | null = null;

  // Strip Yahoo iPhone signature blocks
  working = working.replace(
    /\n*Sent from Yahoo Mail for iPhone[\s\S]*?(?=\nBegin forwarded message:|\n---------- Forwarded message|$)/gi,
    "\n"
  );

  // Iteratively unwrap Gmail forward headers (handles Fwd: inside Fwd:)
  for (let i = 0; i < 4; i++) {
    const gmailMatch = working.match(
      /-{5,}\s*Forwarded message\s*-{5,}\s*\n([\s\S]*?)\n\s*\n([\s\S]*)$/i
    );
    if (!gmailMatch) break;
    const headerBlock = gmailMatch[1];
    const fromM = headerBlock.match(/^From:\s*(.+)$/im);
    const subjM = headerBlock.match(/^Subject:\s*(.+)$/im);
    const dateM = headerBlock.match(/^(?:Date|Sent):\s*(.+)$/im);
    if (fromM) innerFrom = fromM[1].trim();
    if (subjM) innerSubject = stripForwardPrefixes(subjM[1].trim());
    if (dateM) {
      const d = parseHumanDate(dateM[1].trim());
      if (d) innerDate = d;
    }
    working = gmailMatch[2];
  }

  // Unwrap Yahoo Mail "Begin forwarded message:" blocks
  for (let i = 0; i < 4; i++) {
    const yahooStart = working.search(/Begin forwarded message:/i);
    if (yahooStart < 0) break;
    const afterMarker = working.slice(yahooStart);
    const onWroteMatch = afterMarker.match(
      /Begin forwarded message:\s*\n+\s*On\s+([\s\S]{5,240}?)\s+wrote:\s*\n+([\s\S]*)$/i
    );
    if (onWroteMatch) {
      const wroteMeta = onWroteMatch[1].replace(/\n/g, " ").replace(/\s+/g, " ").trim();
      const emailInMeta = wroteMeta.match(/<([^<>@\s]+@[^<>@\s]+)>/);
      if (emailInMeta) {
        innerFrom = emailInMeta[1].trim().toLowerCase();
      } else {
        const plainEmail = wroteMeta.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
        if (plainEmail) innerFrom = plainEmail[1].trim().toLowerCase();
      }
      const dateInMeta = parseHumanDate(wroteMeta);
      if (dateInMeta) innerDate = dateInMeta;
      working = onWroteMatch[2];
      continue;
    }

    // Fallback: Yahoo desktop headers (From: / Date: / Subject: after marker)
    const blockMatch = afterMarker.match(
      /Begin forwarded message:\s*\n+([\s\S]*?)\n\s*\n([\s\S]*)$/i
    );
    if (!blockMatch) break;
    const hdr = blockMatch[1];
    const fromM = hdr.match(/^From:\s*(.+)$/im);
    const subjM = hdr.match(/^Subject:\s*(.+)$/im);
    const dateM = hdr.match(/^(?:Date|Sent):\s*(.+)$/im);
    if (fromM) innerFrom = fromM[1].trim();
    if (subjM) innerSubject = stripForwardPrefixes(subjM[1].trim());
    if (dateM) {
      const d = parseHumanDate(dateM[1].trim());
      if (d) innerDate = d;
    }
    working = blockMatch[2];
  }

  return {
    innerText: working.trim(),
    innerSubject,
    innerFrom,
    innerDate,
  };
}

/**
 * Extracts a value for a PayPal-style multi-line label block such as:
 *   *Note from Ming Hong*
 *
 *   Eason - Dec 23rd
 */
function extractPayPalSectionValue(
  lines: string[],
  labelMatcher: RegExp
): string | null {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const unbold = stripMarkdownWrappers(line);
    if (!labelMatcher.test(unbold)) continue;

    // Inline format: "Transaction ID: 9JW401..."
    const colonMatch = unbold.match(/^[^:]+:\s*(.+)$/);
    if (colonMatch && colonMatch[1].trim()) {
      return stripMarkdownWrappers(colonMatch[1]);
    }

    // Multi-line format: next non-empty line holds the value
    const collected: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j].trim();
      if (!next) {
        if (collected.length > 0) break;
        continue;
      }
      // Stop if we hit the next bold heading, link line, divider, or tip block
      if (
        (next.startsWith("*") && next.endsWith("*") && next.length > 2) ||
        next.startsWith("[image:") ||
        next.startsWith("Go to PayPal") ||
        next.startsWith("---") ||
        next.startsWith("<https://")
      ) {
        break;
      }
      collected.push(next);
      if (collected.length >= 2) break;
    }
    if (collected.length > 0) {
      return stripMarkdownWrappers(collected.join(" "));
    }
  }
  return null;
}

function extractInlineField(text: string, labelPattern: string): string | null {
  const re = new RegExp(`^\\s*\\*?${labelPattern}\\*?\\s*:\\s*(.+?)\\s*$`, "im");
  const m = text.match(re);
  if (!m) return null;
  const val = stripMarkdownWrappers(m[1]);
  return val || null;
}

function findNonSystemEmail(
  text: string,
  excludeEmails: Set<string>
): string | null {
  const matches = text.matchAll(
    /\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/g
  );
  for (const m of matches) {
    const email = m[1].toLowerCase();
    if (excludeEmails.has(email)) continue;
    if (
      email.endsWith("@paypal.com") ||
      email.endsWith("@intl.paypal.com") ||
      email.endsWith("@wellsfargo.com") ||
      email.endsWith("@notify.wellsfargo.com") ||
      email.endsWith("@chase.com") ||
      email.endsWith("@bankofamerica.com") ||
      email.endsWith("@ealerts.bankofamerica.com") ||
      email.endsWith("@citi.com") ||
      email.endsWith("@zellepay.com") ||
      email.endsWith("@resend.app")
    ) {
      continue;
    }
    return email;
  }
  return null;
}

function cleanDisplayText(text: string): string {
  const cleaned = normalizeWhitespace(text)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (cleaned.length <= MAX_RAW_TEXT_LEN) return cleaned;
  return `${cleaned.slice(0, MAX_RAW_TEXT_LEN)}\n… [truncated]`;
}

function parsePayPal(
  unwrapped: UnwrappedEmail,
  excludeEmails: Set<string>
): Partial<ParsedPaymentEmail> {
  const text = unwrapped.innerText;
  const subj = unwrapped.innerSubject ?? "";
  const lines = text.split("\n");

  const isOutgoing =
    /\byou sent (?:a payment|money|\$[\d,]+(?:\.\d{2})?)/i.test(text) ||
    /\byou sent (?:a payment|money|\$[\d,]+(?:\.\d{2})?)/i.test(subj) ||
    /\breceipt for your payment to\b/i.test(text) ||
    /\breceipt for your payment to\b/i.test(subj);

  let payerName: string | null = null;
  let amount: number | null = null;

  // Match "<Name> sent you $45.00 USD" in body or subject
  const sentYouRe =
    /^([^\n]{2,80}?)\s+sent you\s+\$([\d,]+(?:\.\d{1,2})?)(?:\s*USD)?\b/im;
  const bodySentMatch = text.match(sentYouRe);
  const subjSentMatch = subj.match(
    /^(.{2,80}?)\s+sent you\s+\$([\d,]+(?:\.\d{1,2})?)(?:\s*USD)?\b/i
  );

  if (bodySentMatch) {
    payerName = stripMarkdownWrappers(bodySentMatch[1]);
    amount = parseAmountString(bodySentMatch[2]);
  } else if (subjSentMatch) {
    payerName = stripMarkdownWrappers(subjSentMatch[1]);
    amount = parseAmountString(subjSentMatch[2]);
  }

  // Multi-line Amount fallback: *Amount*\n\n$45.00 USD
  if (amount === null) {
    const amountVal = extractPayPalSectionValue(lines, /^Amount$/i);
    amount = parseAmountString(amountVal);
  }
  if (amount === null) {
    const genericAmt = text.match(/\$([\d,]+\.\d{2})\s*USD\b/i);
    if (genericAmt) amount = parseAmountString(genericAmt[1]);
  }

  const memo =
    extractPayPalSectionValue(lines, /^Note(?:\s+from\s+.+)?$/i) ??
    extractPayPalSectionValue(lines, /^Message(?:\s+from\s+.+)?$/i) ??
    extractPayPalSectionValue(lines, /^Memo$/i);

  const txRefRaw =
    extractPayPalSectionValue(lines, /^Transaction\s*ID$/i) ??
    extractInlineField(text, "Transaction\\s*ID");
  const transactionRef = txRefRaw
    ? txRefRaw.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || null
    : null;

  const txDateRaw =
    extractPayPalSectionValue(lines, /^Transaction\s*date$/i) ??
    extractInlineField(text, "Transaction\\s*date") ??
    extractInlineField(text, "Date");
  const parsedDate = parseHumanDate(txDateRaw) ?? unwrapped.innerDate;

  const payerEmail = findNonSystemEmail(text, excludeEmails);

  return {
    parsedSource: "paypal",
    parseStatus: isOutgoing
      ? "outgoing_warning"
      : amount !== null
        ? "parsed"
        : "partial",
    amount,
    paymentDatetime: parsedDate ?? undefined,
    payerName,
    payerEmail,
    memo,
    transactionRef,
  };
}

function parseZelle(
  unwrapped: UnwrappedEmail,
  excludeEmails: Set<string>
): Partial<ParsedPaymentEmail> {
  const text = unwrapped.innerText;
  const subj = unwrapped.innerSubject ?? "";

  const isOutgoing =
    /\byou sent\s+\$[\d,]+(?:\.\d{2})?\s+to\b/i.test(text) ||
    /\byou sent money with zelle/i.test(subj);

  let payerName: string | null = null;
  let amount: number | null = null;

  // Wells Fargo / standard format: "CHIAO SUN sent you $290.00"
  const sentYouMatch = text.match(
    /^([^\n]{2,80}?)\s+sent you\s+\$([\d,]+(?:\.\d{1,2})?)\b/im
  );
  if (sentYouMatch) {
    payerName = stripMarkdownWrappers(sentYouMatch[1]);
    amount = parseAmountString(sentYouMatch[2]);
  }

  // Chase / BofA / Citi format: "You received $160.00 from Jane Smith"
  if (amount === null || !payerName) {
    const receivedFromMatch = text.match(
      /you\s+received\s+\$([\d,]+(?:\.\d{1,2})?)\s+from\s+([^\n.,]{2,80})/i
    );
    if (receivedFromMatch) {
      if (amount === null) amount = parseAmountString(receivedFromMatch[1]);
      if (!payerName) payerName = stripMarkdownWrappers(receivedFromMatch[2]);
    }
  }

  // Fallback amount match
  if (amount === null) {
    const amtField =
      extractInlineField(text, "Amount") ??
      text.match(/\$([\d,]+\.\d{2})\b/)?.[1] ??
      null;
    amount = parseAmountString(amtField);
  }

  // Fallback sender field
  if (!payerName) {
    payerName =
      extractInlineField(text, "From") ??
      extractInlineField(text, "Sender") ??
      null;
    if (payerName && /@|wellsfargo|chase|bankofamerica|citi/i.test(payerName)) {
      payerName = null;
    }
  }

  // Confirmation / Reference number (Wells Fargo uses "Confirmation: *BACmfzypmt4k*")
  const confRaw =
    extractInlineField(text, "Confirmation(?:\\s*(?:number|#|code|ID))?") ??
    extractInlineField(text, "Reference(?:\\s*(?:number|#|ID))?") ??
    extractInlineField(text, "Transaction(?:\\s*(?:number|#|ID))?");
  const transactionRef = confRaw
    ? confRaw.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || null
    : null;

  // Date field (Wells Fargo uses "Date: *12/22/2026*")
  const dateRaw =
    extractInlineField(text, "Date") ??
    extractInlineField(text, "Sent\\s+on") ??
    extractInlineField(text, "Transaction\\s+date");
  const parsedDate = parseHumanDate(dateRaw) ?? unwrapped.innerDate;

  // Memo / Message (Wells Fargo uses "Memo: *Andrew and Aurora December*")
  const memo =
    extractInlineField(text, "Memo") ??
    extractInlineField(text, "Message") ??
    extractInlineField(text, "Note");

  const payerEmail = findNonSystemEmail(text, excludeEmails);

  return {
    parsedSource: "zelle",
    parseStatus: isOutgoing
      ? "outgoing_warning"
      : amount !== null
        ? "parsed"
        : "partial",
    amount,
    paymentDatetime: parsedDate ?? undefined,
    payerName,
    payerEmail,
    memo,
    transactionRef,
  };
}

export function parsePaymentEmail(
  input: ParsePaymentEmailInput
): ParsedPaymentEmail {
  const outerFrom = input.from?.trim() || null;
  const outerSubject = input.subject?.trim() || null;
  const receivedAt =
    input.receivedAt instanceof Date
      ? input.receivedAt
      : input.receivedAt && !Number.isNaN(Date.parse(input.receivedAt))
        ? new Date(input.receivedAt)
        : new Date();

  const rawBody =
    input.text && input.text.trim().length > 0
      ? normalizeWhitespace(input.text)
      : input.html
        ? htmlToPlainText(input.html)
        : "";

  const unwrapped = unwrapForwardedContent(rawBody, outerSubject, outerFrom);
  const fullInspect = `${unwrapped.innerFrom ?? ""}\n${unwrapped.innerSubject ?? ""}\n${unwrapped.innerText}`;

  // Exclude forwarder/coach addresses when scanning body for payer email
  const excludeEmails = new Set<string>();
  const outerEmailMatch = outerFrom?.match(
    /([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/
  );
  if (outerEmailMatch) excludeEmails.add(outerEmailMatch[1].toLowerCase());
  const innerEmailMatch = unwrapped.innerFrom?.match(
    /([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/
  );
  if (innerEmailMatch) excludeEmails.add(innerEmailMatch[1].toLowerCase());
  // Also exclude all email addresses in the outer forwarded headers
  for (const m of rawBody.matchAll(
    /^(?:From|To):\s*.*?([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/gim
  )) {
    excludeEmails.add(m[1].toLowerCase());
  }

  const isZelle =
    /\bzelle\b/i.test(fullInspect) ||
    /wellsfargo\.com/i.test(unwrapped.innerFrom ?? "");
  const isPayPal =
    /paypal\.com/i.test(unwrapped.innerFrom ?? "") ||
    (/\bpaypal\b/i.test(fullInspect) && !isZelle) ||
    /\*Transaction\s+ID\*/i.test(unwrapped.innerText);

  let partial: Partial<ParsedPaymentEmail>;
  if (isPayPal) {
    partial = parsePayPal(unwrapped, excludeEmails);
  } else if (isZelle) {
    partial = parseZelle(unwrapped, excludeEmails);
  } else {
    // Unknown template fallback — preserve raw email for manual 1-click entry
    const fallbackAmt = parseAmountString(
      unwrapped.innerText.match(/\$([\d,]+\.\d{2})\b/)?.[1] ?? null
    );
    partial = {
      parsedSource: null,
      parseStatus: "partial",
      amount: fallbackAmt,
      paymentDatetime: unwrapped.innerDate ?? receivedAt,
      payerName: null,
      payerEmail: findNonSystemEmail(unwrapped.innerText, excludeEmails),
      memo: null,
      transactionRef: null,
    };
  }

  return {
    parsedSource: partial.parsedSource ?? null,
    parseStatus: partial.parseStatus ?? "partial",
    amount: partial.amount ?? null,
    paymentDatetime: partial.paymentDatetime ?? receivedAt,
    payerName: partial.payerName ?? null,
    payerEmail: partial.payerEmail ?? null,
    memo: partial.memo ?? null,
    transactionRef: partial.transactionRef ?? null,
    rawSubject: outerSubject,
    rawFrom: outerFrom,
    rawText: cleanDisplayText(unwrapped.innerText || rawBody),
  };
}
