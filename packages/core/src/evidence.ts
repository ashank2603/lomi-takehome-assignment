import { normalize, normalizeWithMap, type NormalizedText } from "./normalize.js";

export const MIN_EVIDENCE_LENGTH = 3;

export type EvidenceCheck =
  | { ok: true; start: number; end: number }
  | { ok: false; reason: "evidence_missing" | "evidence_too_short" | "evidence_not_found" };

/**
 * Checks that a quoted passage appears in the parsed text of the version being
 * extracted. On success returns [start, end) offsets into the RAW parsed text,
 * for highlighting. Pass a precomputed NormalizedText when checking many quotes.
 */
export function validateEvidence(parsed: string | NormalizedText, evidence: string | null): EvidenceCheck {
  if (evidence === null) return { ok: false, reason: "evidence_missing" };
  const quote = normalize(evidence);
  if (quote.length < MIN_EVIDENCE_LENGTH) return { ok: false, reason: "evidence_too_short" };

  const haystack = typeof parsed === "string" ? normalizeWithMap(parsed) : parsed;
  const at = haystack.text.indexOf(quote);
  if (at < 0) return { ok: false, reason: "evidence_not_found" };

  const start = haystack.map[at];
  const last = haystack.map[at + quote.length - 1];
  if (start === undefined || last === undefined) return { ok: false, reason: "evidence_not_found" };
  return { ok: true, start, end: last + 1 };
}

export type FieldType = "string" | "date" | "money" | "number" | "percent";

/**
 * Plausibility check: does the extracted value actually appear inside its quote?
 * Returns a warning code, or null when it does. This never turns a value into a
 * gap — the quote is verified; the reviewer is just told to look closer.
 */
export function valueWarning(value: string, evidence: string, type: string): string | null {
  switch (type) {
    case "money":
    case "number":
    case "percent": {
      const target = parseNumber(value);
      if (target === null) return "value_not_numeric";
      return numbersIn(evidence).some((candidate) => Math.abs(candidate - target) < 1e-9)
        ? null
        : "value_not_in_evidence";
    }
    case "date": {
      const target = parseDate(value);
      if (target === null) return "value_not_a_date";
      return datesIn(evidence).includes(target) ? null : "value_not_in_evidence";
    }
    default: {
      const haystack = normalize(evidence).toLowerCase();
      const needle = normalize(value).toLowerCase();
      return needle.length > 0 && haystack.includes(needle) ? null : "value_not_in_evidence";
    }
  }
}

export function parseNumber(raw: string): number | null {
  const match = /-?\d[\d,]*(?:\.\d+)?|-?\.\d+/.exec(raw);
  if (!match) return null;
  const value = Number(match[0].replace(/,/g, ""));
  return Number.isFinite(value) ? value : null;
}

function numbersIn(text: string): number[] {
  return [...text.matchAll(/\d[\d,]*(?:\.\d+)?/g)]
    .map((match) => Number(match[0].replace(/,/g, "")))
    .filter((value) => Number.isFinite(value));
}

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

function iso(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1) return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function monthIndex(name: string): number {
  const lower = name.toLowerCase();
  return MONTHS.findIndex((month) => month === lower || month.slice(0, 3) === lower.slice(0, 3)) + 1;
}

/** Parses ISO, "March 1, 2025", "1 March 2025", and M/D/YYYY into YYYY-MM-DD. */
export function parseDate(raw: string): string | null {
  return datesIn(raw)[0] ?? null;
}

function datesIn(text: string): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g)) {
    const value = iso(Number(m[1]), Number(m[2]), Number(m[3]));
    if (value) found.push(value);
  }
  for (const m of text.matchAll(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/g)) {
    const month = monthIndex(m[1] ?? "");
    const value = month > 0 ? iso(Number(m[3]), month, Number(m[2])) : null;
    if (value) found.push(value);
  }
  for (const m of text.matchAll(/\b(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/g)) {
    const month = monthIndex(m[2] ?? "");
    const value = month > 0 ? iso(Number(m[3]), month, Number(m[1])) : null;
    if (value) found.push(value);
  }
  for (const m of text.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g)) {
    const value = iso(Number(m[3]), Number(m[1]), Number(m[2]));
    if (value) found.push(value);
  }
  return found;
}
