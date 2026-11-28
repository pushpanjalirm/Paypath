// The app clock. Every business rule that depends on time reads it from here,
// never from Date.now(), so the rules can be tested without waiting:
//
//   LEVYLINE_NOW=2026-11-28T19:55:00Z   start the app clock at this moment
//   LEVYLINE_DAY_MINUTES=5              a day lasts 5 real minutes (time runs 288x)
//   LEVYLINE_CLOCK_FROZEN=1             the clock doesn't move at all
//
// The same settings can be changed while the app runs on the Dev clock page
// (/settings/clock). Those are stored in the database, so a restart carries on
// from the same app time instead of jumping back.

import { appTime, irishDate, type ClockSettings } from "@/domain/time";

import { one, query } from "./sql";

const g = globalThis as unknown as { levylineBoot?: number; levylineClock?: { at: number; settings: ClockSettings & { source: "env" | "database" } } };
g.levylineBoot ??= Date.now();

function envSettings(): ClockSettings {
  const fixed = process.env.LEVYLINE_NOW ? Date.parse(process.env.LEVYLINE_NOW) : NaN;
  const dayMinutes = Number(process.env.LEVYLINE_DAY_MINUTES);
  return {
    anchorReal: g.levylineBoot!,
    anchorApp: Number.isFinite(fixed) ? fixed : g.levylineBoot!,
    dayMinutes: dayMinutes > 0 ? dayMinutes : 1440,
    frozen: /^(1|true|yes)$/i.test(process.env.LEVYLINE_CLOCK_FROZEN ?? ""),
  };
}

export async function getClockSettings(): Promise<ClockSettings & { source: "env" | "database" }> {
  if (g.levylineClock && Date.now() - g.levylineClock.at < 1000) return g.levylineClock.settings;
  const row = await one<{ anchor_real: Date | null; anchor_app: Date | null; day_minutes: string | null; frozen: boolean }>(
    "select anchor_real, anchor_app, day_minutes, frozen from app_clock where id = 1",
  );
  if (!row?.anchor_real || !row.anchor_app) {
    const settings = { ...envSettings(), source: "env" as const };
    g.levylineClock = { at: Date.now(), settings };
    return settings;
  }
  const settings = {
    source: "database" as const,
    anchorReal: row.anchor_real.getTime(),
    anchorApp: row.anchor_app.getTime(),
    dayMinutes: Number(row.day_minutes) > 0 ? Number(row.day_minutes) : 1440,
    frozen: row.frozen,
  };
  g.levylineClock = { at: Date.now(), settings };
  return settings;
}

/** The current app time. */
export async function now(): Promise<Date> {
  return appTime(await getClockSettings(), Date.now());
}

/** Today's Irish date on the app clock, YYYY-MM-DD. */
export async function today(): Promise<string> {
  return irishDate(await now());
}

export async function setClock(input: { appNow?: string | null; dayMinutes?: number; frozen?: boolean; reset?: boolean }) {
  g.levylineClock = undefined;
  if (input.reset) {
    await query("update app_clock set anchor_real = null, anchor_app = null, day_minutes = null, frozen = false where id = 1");
    return;
  }
  const current = await getClockSettings();
  const realNow = Date.now();
  const appNow = input.appNow ? Date.parse(input.appNow) : appTime(current, realNow).getTime();
  if (!Number.isFinite(appNow)) throw new Error("Invalid date");
  await query(
    "update app_clock set anchor_real = $1, anchor_app = $2, day_minutes = $3, frozen = $4 where id = 1",
    [new Date(realNow), new Date(appNow), input.dayMinutes ?? current.dayMinutes, input.frozen ?? current.frozen],
  );
  g.levylineClock = undefined;
}
