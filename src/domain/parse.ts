// Parsing and tidying the values in an agent's export. Rule 1: never guess a
// number or a date. Each parser either returns a value it is sure of (with a
// note if it had to tidy the input) or an error that becomes a skip reason.

export type Parsed<T> =
  | { ok: true; value: T; tidied?: string }
  | { ok: false; error: string };

// ---------------------------------------------------------------- money ----

/** Parses an amount into integer cents. */
export function parseMoney(raw: string | undefined, field = "Amount"): Parsed<number> {
  const input = (raw ?? "").trim();
  if (!input) return { ok: false, error: `${field} is blank` };

  let s = input.replace(/\s/g, "");
  const notes: string[] = [];
  if (/^-?€|^€-?/.test(s) || /€$/.test(s)) {
    s = s.replace("€", "");
    notes.push("removed €");
  }
  if (/^\(.*\)$/.test(s)) {
    return { ok: false, error: `${field} "${input}" uses brackets; we won't guess the sign` };
  }

  // Plain: 1234, 1234.5, 1234.56, -120.00
  if (/^-?\d+(\.\d{1,2})?$/.test(s)) {
    return withNote(toCents(s), notes, input);
  }
  // Thousands commas with a decimal point: 1,495.00 / 12,340.5
  if (/^-?\d{1,3}(,\d{3})+\.\d{1,2}$/.test(s)) {
    notes.push("removed thousands separator");
    return withNote(toCents(s.replace(/,/g, "")), notes, input);
  }
  // 1.340,00 (European) or 1,340 (thousands or decimal?) are ambiguous.
  if (/^-?[\d.,]+$/.test(s)) {
    return {
      ok: false,
      error: `${field} "${input}" is ambiguous: it could be read with "," or "." as the decimal separator`,
    };
  }
  return { ok: false, error: `${field} "${input}" is not a number` };
}

function toCents(s: string): number {
  const negative = s.startsWith("-");
  const [whole, frac = ""] = s.replace("-", "").split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return negative ? -cents : cents;
}

function withNote(value: number, notes: string[], input: string): Parsed<number> {
  return notes.length
    ? { ok: true, value, tidied: `"${input}" read as ${formatCents(value)} (${notes.join(", ")})` }
    : { ok: true, value };
}

export function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const euros = Math.floor(abs / 100).toLocaleString("en-IE");
  return `${sign}€${euros}.${String(abs % 100).padStart(2, "0")}`;
}

export function centsToDecimal(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** "1234.50" (from Postgres numeric) -> 123450 */
export function decimalToCents(value: string | number): number {
  const s = typeof value === "number" ? value.toFixed(2) : value;
  return toCents(s.includes(".") ? s : `${s}.00`);
}

// ---------------------------------------------------------------- dates ----

/** How to read dd/dd/yyyy dates in this file. Staff choose; we only suggest. */
export type SlashOrder = "DMY" | "MDY";

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

/** Parses a due date into YYYY-MM-DD. */
export function parseDate(
  raw: string | undefined,
  slashOrder: SlashOrder | null,
  field = "Due date",
): Parsed<string> {
  const input = (raw ?? "").trim();
  if (!input) return { ok: false, error: `${field} is blank` };

  let m = input.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) {
    return build(+m[1], +m[2], +m[3], input, field, `"${input}" read as ISO date`);
  }

  m = input.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\.?\s+(\d{4})$/);
  if (m) {
    const key = m[2].toLowerCase();
    const month = MONTHS[key] ?? MONTHS[key.slice(0, 3)];
    if (!month) return { ok: false, error: `${field} "${input}" has an unknown month` };
    return build(+m[3], month, +m[1], input, field, `"${input}" read as a written date`);
  }

  m = input.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/);
  if (m) {
    const a = +m[1];
    const b = +m[2];
    const year = +m[3];
    if (a > 12 && b > 12) return { ok: false, error: `${field} "${input}" is not a valid date` };
    if (!slashOrder) {
      if (a !== b && a <= 12 && b <= 12) {
        return {
          ok: false,
          error: `${field} "${input}" could be day/month or month/day; choose the file's date format first`,
        };
      }
    }
    // Contradicts the chosen order (e.g. 31/10 in an MM/DD file): never flip it.
    if (slashOrder === "MDY" && a > 12) {
      return { ok: false, error: `${field} "${input}" doesn't fit the MM/DD/YYYY format chosen for this file` };
    }
    if (slashOrder === "DMY" && b > 12) {
      return { ok: false, error: `${field} "${input}" doesn't fit the DD/MM/YYYY format chosen for this file` };
    }
    const order = slashOrder ?? (a > 12 ? "DMY" : "MDY");
    const [day, month] = order === "DMY" ? [a, b] : [b, a];
    return build(year, month, day, input, field);
  }

  return { ok: false, error: `${field} "${input}" is not a date we recognise` };
}

function build(
  year: number,
  month: number,
  day: number,
  input: string,
  field: string,
  tidied?: string,
): Parsed<string> {
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    month < 1 || month > 12 ||
    d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day
  ) {
    return { ok: false, error: `${field} "${input}" doesn't exist on the calendar` };
  }
  const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return tidied ? { ok: true, value: iso, tidied: `${tidied} (${iso})` } : { ok: true, value: iso };
}

/**
 * Looks at every slash date in a column and suggests an order. Returns null
 * when the file gives no evidence either way, or contradicts itself.
 */
export function detectSlashOrder(values: string[]): {
  suggestion: SlashOrder | null;
  dmyEvidence: number;
  mdyEvidence: number;
  ambiguous: number;
} {
  let dmy = 0;
  let mdy = 0;
  let ambiguous = 0;
  for (const v of values) {
    const m = v.trim().match(/^(\d{1,2})[/.](\d{1,2})[/.]\d{4}$/);
    if (!m) continue;
    const a = +m[1];
    const b = +m[2];
    if (a > 12 && b <= 12) dmy++;
    else if (b > 12 && a <= 12) mdy++;
    else if (a !== b) ambiguous++;
  }
  const suggestion = dmy > 0 && mdy === 0 ? "DMY" : mdy > 0 && dmy === 0 ? "MDY" : null;
  return { suggestion, dmyEvidence: dmy, mdyEvidence: mdy, ambiguous };
}

// ------------------------------------------------------------- contacts ----

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseEmail(raw: string | undefined): Parsed<string | null> {
  const input = raw ?? "";
  const s = input.trim().toLowerCase();
  if (!s) return { ok: true, value: null };
  if (!EMAIL_PATTERN.test(s)) return { ok: false, error: `Email "${input.trim()}" isn't a usable address` };
  return s !== input
    ? { ok: true, value: s, tidied: `email "${input}" tidied to "${s}"` }
    : { ok: true, value: s };
}

export function isUsableEmail(email: string | null | undefined): email is string {
  return !!email && EMAIL_PATTERN.test(email);
}

/** Normalises Irish numbers to +353 form; keeps other international numbers. */
export function parsePhone(raw: string | undefined): Parsed<string | null> {
  const input = (raw ?? "").trim();
  if (!input) return { ok: true, value: null };
  const digits = input.replace(/[\s()-]/g, "");
  let value: string | null = null;
  if (/^\+353\d{8,9}$/.test(digits)) value = digits;
  else if (/^0\d{8,9}$/.test(digits)) value = `+353${digits.slice(1)}`;
  else if (/^00\d{9,14}$/.test(digits)) value = `+${digits.slice(2)}`;
  else if (/^\+\d{9,14}$/.test(digits)) value = digits;
  if (!value) return { ok: false, error: `Phone "${input}" looks incomplete` };
  // Reformatting a valid number isn't worth listing as a tidy-up.
  return { ok: true, value };
}

// ---------------------------------------------------------------- names ----

/** Trims and collapses spaces; title-cases names typed in ALL CAPS. */
export function tidyName(raw: string | undefined): Parsed<string> {
  const input = raw ?? "";
  let s = input.trim().replace(/\s+/g, " ");
  if (!s) return { ok: false, error: "Owner name is blank" };
  if (s === s.toUpperCase() && /[A-Z]/.test(s)) {
    s = s
      .toLowerCase()
      .replace(/(^|[\s'-])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase());
  }
  return s !== input ? { ok: true, value: s, tidied: `name "${input}" tidied to "${s}"` } : { ok: true, value: s };
}

/** Lower-case, accent-free, single-spaced: for comparing names. */
export function nameKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9' ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** For matching developments/clients: "Harbourview" and "Harbour View" match. */
export function compactKey(name: string): string {
  return nameKey(name).replace(/[\s']/g, "");
}

export function firstName(fullName: string): string {
  return fullName.split(" ")[0] ?? fullName;
}
