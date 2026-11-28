// Time rules, kept free of I/O so they can be unit tested.
//
// The app runs on an "app clock" (see src/server/clock.ts): normally real time,
// but in development it can be pinned to a chosen moment, frozen, or sped up so
// that a "day" lasts a few minutes. Everything here takes the app-clock time as
// an argument and never calls Date.now() itself.

export const IRISH_TZ = "Europe/Dublin";

export type ClockSettings = {
  anchorReal: number; // ms, real time when the clock was last set
  anchorApp: number; // ms, app time at that real moment
  dayMinutes: number; // how many real minutes an app day lasts (1440 = real time)
  frozen: boolean;
};

/** App-clock time for a given real time. */
export function appTime(settings: ClockSettings, realNow: number): Date {
  if (settings.frozen) return new Date(settings.anchorApp);
  const speed = 1440 / settings.dayMinutes;
  return new Date(settings.anchorApp + (realNow - settings.anchorReal) * speed);
}

/** How many real ms correspond to `appMs` of app time (for scheduling ticks). */
export function realDuration(settings: ClockSettings, appMs: number): number {
  return (appMs * settings.dayMinutes) / 1440;
}

export type LocalParts = {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  weekday: number; // 0 = Sunday ... 6 = Saturday
};

const partsFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: IRISH_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  weekday: "short",
  hourCycle: "h23",
});

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function irishParts(at: Date): LocalParts {
  const parts = Object.fromEntries(
    partsFormatter.formatToParts(at).map((p) => [p.type, p.value]),
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    weekday: WEEKDAYS.indexOf(parts.weekday),
  };
}

/** Irish calendar date as YYYY-MM-DD: the "day" for rule 9's one-email-per-day. */
export function irishDate(at: Date): string {
  const p = irishParts(at);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** The UTC instant of a wall-clock time in Ireland (handles GMT/IST). */
export function irishLocalToInstant(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
): Date {
  const wanted = Date.UTC(year, month - 1, day, hour, minute);
  let guess = wanted;
  for (let i = 0; i < 3; i++) {
    const p = irishParts(new Date(guess));
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    guess += wanted - shown;
  }
  return new Date(guess);
}

export const CONTACT_START_HOUR = 8;
export const CONTACT_END_HOUR = 20;

/** Rule 9: Monday to Saturday, 08:00 to 20:00 Irish time. 20:00 itself is outside. */
export function isWithinContactHours(at: Date): boolean {
  const p = irishParts(at);
  if (p.weekday === 0) return false;
  return p.hour >= CONTACT_START_HOUR && p.hour < CONTACT_END_HOUR;
}

/** The next moment (>= at) inside contact hours. */
export function nextContactWindow(at: Date): Date {
  if (isWithinContactHours(at)) return at;
  const p = irishParts(at);
  // Today at 08:00 if we're before it on Mon-Sat, otherwise start from tomorrow.
  let { year, month, day } = p;
  if (!(p.weekday !== 0 && p.hour < CONTACT_START_HOUR)) {
    ({ year, month, day } = addDays(year, month, day, 1));
  }
  for (let i = 0; i < 8; i++) {
    const candidate = irishLocalToInstant(year, month, day, CONTACT_START_HOUR);
    if (isWithinContactHours(candidate)) return candidate;
    ({ year, month, day } = addDays(year, month, day, 1));
  }
  throw new Error("No contact window found within a week");
}

/** Start of the next Irish calendar day after `at`, then moved into contact hours. */
export function nextDayWindow(at: Date): Date {
  const p = irishParts(at);
  const next = addDays(p.year, p.month, p.day, 1);
  return nextContactWindow(irishLocalToInstant(next.year, next.month, next.day, 0));
}

// ---- date-only helpers (YYYY-MM-DD strings compare correctly as strings) ----

export function addDaysIso(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const r = addDays(y, m, d, days);
  return `${r.year}-${pad(r.month)}-${pad(r.day)}`;
}

export function daysBetweenIso(from: string, to: string): number {
  const a = Date.UTC(...ymd(from));
  const b = Date.UTC(...ymd(to));
  return Math.round((b - a) / 86_400_000);
}

function ymd(iso: string): [number, number, number] {
  const [y, m, d] = iso.split("-").map(Number);
  return [y, m - 1, d];
}

function addDays(year: number, month: number, day: number, n: number) {
  const d = new Date(Date.UTC(year, month - 1, day + n));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function pad(n: number) {
  return String(n).padStart(2, "0");
}

const longDate = new Intl.DateTimeFormat("en-IE", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

/** "2026-10-01" -> "1 October 2026" */
export function formatIsoDate(iso: string): string {
  return longDate.format(new Date(`${iso}T00:00:00Z`));
}
