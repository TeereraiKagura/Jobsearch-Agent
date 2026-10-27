import type { JobCard, Window } from "./types.js";
import { ageTextToDate } from "./window.js";

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export interface NormalizeResult {
  fresh: JobCard[];
  retrieved: number;
  already_seen: number;
  too_old: number;
}

/**
 * Step 3: drop seen IDs, merge the same role at the same company listed in several
 * cities, and drop anything posted before the window.
 */
export function normalize(cards: JobCard[], seenIds: Iterable<string>, window: Window): NormalizeResult {
  const seen = new Set(seenIds);
  const byId = new Map<string, JobCard>();
  for (const c of cards) if (!byId.has(c.job_id)) byId.set(c.job_id, { ...c, also_listed_in: [...c.also_listed_in] });
  const unique = [...byId.values()];

  const unseen = unique.filter((c) => !seen.has(c.job_id));
  let tooOld = 0;
  const inWindow: JobCard[] = [];
  for (const c of unseen) {
    const posted = c.posted ?? ageTextToDate(c.age_text, window.run_date);
    // Unknown dates are kept: the search URL already filtered by recency.
    if (posted && posted < window.since) {
      tooOld++;
      continue;
    }
    inWindow.push({ ...c, posted });
  }

  const merged = new Map<string, JobCard>();
  for (const c of inWindow) {
    const k = `${key(c.title)}|${key(c.company)}`;
    const existing = merged.get(k);
    if (!existing) {
      merged.set(k, c);
    } else if (c.location && c.location !== existing.location && !existing.also_listed_in.includes(c.location)) {
      existing.also_listed_in.push(c.location);
      existing.early_applicant ||= c.early_applicant;
      if (c.posted && (!existing.posted || c.posted > existing.posted)) existing.posted = c.posted;
    }
  }

  return { fresh: [...merged.values()], retrieved: unique.length, already_seen: unique.length - unseen.length, too_old: tooOld };
}
