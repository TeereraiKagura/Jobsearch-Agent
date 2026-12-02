import type { SearchConfig, Window } from "./types.js";

const DAY_MS = 86_400_000;

/** Today's date (YYYY-MM-DD) in the given IANA timezone. */
export function todayIn(timezone: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function addDays(isoDate: string, days: number): string {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / DAY_MS);
}

/**
 * Step 1: window = days since last run, clamped to [1, max]. The LinkedIn recency
 * code is the smallest one that still covers the window, so nothing is missed;
 * postings older than the window are dropped later by date.
 */
export function planWindow(config: SearchConfig, runDate: string): Window {
  const last = config.last_run_date ?? addDays(runDate, -config.search.default_window_days);
  const days = Math.min(Math.max(daysBetween(last, runDate), 1), config.search.max_window_days);
  const codes = Object.entries(config.search.recency_codes)
    .map(([label, code]) => ({ days: parseInt(label, 10), code }))
    .sort((a, b) => a.days - b.days);
  const pick = codes.find((c) => c.days >= days) ?? codes[codes.length - 1]!;
  return { run_date: runDate, since: addDays(runDate, -days), days, recency_code: pick.code };
}

/** Convert LinkedIn age text ("3 hours ago", "2 days ago", "1 week ago") to a date. */
export function ageTextToDate(ageText: string, runDate: string): string | null {
  const text = ageText.toLowerCase();
  if (/just now|moments? ago|minute|hour|today/.test(text)) return runDate;
  if (/yesterday/.test(text)) return addDays(runDate, -1);
  const m = text.match(/(\d+)\+?\s*(day|week|month)/);
  if (!m) return null;
  const n = parseInt(m[1]!, 10);
  const perUnit = { day: 1, week: 7, month: 30 }[m[2] as "day" | "week" | "month"];
  return addDays(runDate, -n * perUnit);
}
