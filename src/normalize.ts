import type { Rejection } from "./rejections.js";
import type { JobCard, Window } from "./types.js";
import { addDays, ageTextToDate } from "./window.js";

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const STATE_NAMES = /\b(alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming|puerto rico)\b/i;
const STATE_ABBR = /\b(AL|AK|AZ|AR|CA|CO|CT|DC|DE|FL|GA|HI|IA|ID|IL|IN|KS|KY|LA|MA|MD|ME|MI|MN|MO|MS|MT|NC|ND|NE|NH|NJ|NM|NV|NY|OH|OK|OR|PA|PR|RI|SC|SD|TN|TX|UT|VA|VT|WA|WI|WV|WY)\b/;
const REGION_WORD = /^(north|northern|south|southern|east|eastern|west|western|central|midwest|midwestern|northeast|northeastern|southeast|southeastern|northwest|northwestern|southwest|southwestern|mid-atlantic|gulf|region|regional|territory|metro|coast|field|based|field-based|remote|us|u\.s\.|usa|and|&)$/i;
const DEGREE = /\b(PhD|PharmD|DNP|DO|RN)\b/;

/** "NY", "Eastern MA, RI", "Austin/San Antonio, TX", "West Coast", but not "Central Nervous System". */
export function isTerritory(segment: string): boolean {
  const s = segment.trim();
  if (!s || DEGREE.test(s)) return false;
  if (STATE_NAMES.test(s) || STATE_ABBR.test(s)) return true;
  return s.split(/[\s,/]+/).filter(Boolean).every((w) => REGION_WORD.test(w));
}

/**
 * Strip trailing territory parts: "MSL - Bone Health - Eastern MA, RI" → "MSL - Bone Health".
 * The posting's own city also counts, for titles with no state ("… -West Los Angeles" in Los Angeles, CA).
 */
export function baseTitle(title: string, location = ""): string {
  const city = location.split(",")[0]!.trim().toLowerCase();
  const isPlace = (s: string) => isTerritory(s) || (city.length >= 3 && s.toLowerCase().includes(city));
  let t = title.trim();
  for (;;) {
    const paren = t.match(/\s*\(([^)]*)\)\s*$/);
    if (paren && isPlace(paren[1]!)) {
      t = t.slice(0, paren.index).trim();
      continue;
    }
    const dashes = [...t.matchAll(/\s+[-–—|]\s+|\s*[–—]\s*|(?<=[a-z])-(?=[A-Z])/g)].at(-1);
    if (dashes && isPlace(t.slice(dashes.index + dashes[0].length))) {
      t = t.slice(0, dashes.index).trim();
      continue;
    }
    const comma = t.lastIndexOf(",");
    if (comma > 0 && isPlace(t.slice(comma + 1))) {
      t = t.slice(0, comma).trim();
      continue;
    }
    break;
  }
  return t.length >= 3 ? t : title.trim();
}

const SENIOR_PREFIX = /^(senior|sr\.?)\s+/i;

/** Every job ID a report row stands for, including merged territory versions. */
export const allJobIds = (c: JobCard): string[] => [c.job_id, ...(c.merged_jobs ?? []).map((m) => m.job_id)];

/**
 * One row per role: the same role at the same company in several places, and its
 * Senior version, becomes one card. The merged jobs keep their IDs and links so they
 * can be applied to individually and never come back as "new".
 */
export function mergeRoles(cards: JobCard[]): JobCard[] {
  const groups = new Map<string, JobCard[]>();
  for (const c of cards) {
    const k = `${key(baseTitle(c.title, c.location).replace(SENIOR_PREFIX, ""))}|${key(c.company)}`;
    groups.set(k, [...(groups.get(k) ?? []), c]);
  }
  return [...groups.values()].map((group) => {
    const first = group[0]!;
    if (group.length === 1) return first;
    const others = group.slice(1);
    const bases = group.map((c) => baseTitle(c.title, c.location));
    const senior = bases.filter((b) => SENIOR_PREFIX.test(b)).length;
    const plain = bases[0]!.replace(SENIOR_PREFIX, "");
    const title = senior === 0 || senior === group.length ? bases[0]! : `${plain} (also Senior)`;
    const postedDates = group.map((c) => c.posted).filter((p): p is string => Boolean(p)).sort();
    return {
      ...first,
      title,
      posted: postedDates.at(-1) ?? first.posted,
      early_applicant: group.some((c) => c.early_applicant),
      also_listed_in: [...new Set(others.map((c) => c.location).filter((l) => l && l !== first.location))],
      merged_jobs: others.map((c) => ({ job_id: c.job_id, url: c.url, location: c.location })),
    };
  });
}

export interface NormalizeResult {
  fresh: JobCard[];
  retrieved: number;
  already_seen: number;
  too_old: number;
  rejected: Rejection[];
}

/**
 * Step 3: drop seen IDs, drop anything posted before the window, then merge the same
 * role listed in several places.
 */
export function normalize(cards: JobCard[], seenIds: Iterable<string>, window: Window, maxCareerAgeDays = 60): NormalizeResult {
  const rejected: Rejection[] = [];
  const seen = new Set(seenIds);
  const byId = new Map<string, JobCard>();
  for (const c of cards) if (!byId.has(c.job_id)) byId.set(c.job_id, c);
  const unique = [...byId.values()];

  const unseen = unique.filter((c) => !seen.has(c.job_id));
  for (const c of unique) if (seen.has(c.job_id)) rejected.push({ card: c, stage: "already seen", reason: "shown in an earlier report" });
  let tooOld = 0;
  const inWindow: JobCard[] = [];
  for (const c of unseen) {
    const posted = c.posted ?? ageTextToDate(c.age_text, window.run_date);
    // Unknown dates are kept: the search URL already filtered by recency.
    // Career sites list everything still open, so "new" there means not shown before.
    const oldest = c.source === "career" ? addDays(window.run_date, -maxCareerAgeDays) : window.since;
    if (posted && posted < oldest) {
      tooOld++;
      rejected.push({ card: { ...c, posted }, stage: "too old", reason: `posted ${posted}, before ${oldest}` });
      continue;
    }
    inWindow.push({ ...c, posted });
  }

  return { fresh: mergeRoles(inWindow), retrieved: unique.length, already_seen: unique.length - unseen.length, too_old: tooOld, rejected };
}
