import type { JobCard } from "../types.js";

/**
 * What the in-page extraction script returns for each job link. Selector fields
 * are filled when the page uses LinkedIn's known card markup (guest or signed-in);
 * `lines` is the card's innerText as a fallback when it doesn't.
 */
export interface RawCard {
  id: string;
  lines: string[];
  title?: string;
  company?: string;
  location?: string;
  datetime?: string;
  age?: string;
}

const AGE_RE = /\b(ago|just now|today|reposted)\b/i;
const EARLY_RE = /be an early applicant/i;
const NOISE_RE = /^(promoted|viewed|applied|easy apply|actively (recruiting|reviewing)|be an early applicant|\d+ (applicants?|benefits?)|.*\bconnections? work here|.*\balumni work here|save|new|verified)$/i;

const clean = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

/** Turn raw card records into normalized cards. Pure: no browser, testable with fixtures. */
export function parseRawCards(raw: RawCard[], query: string, canonicalUrl: string): JobCard[] {
  const seen = new Set<string>();
  const cards: JobCard[] = [];
  for (const r of raw) {
    if (!/^\d{8,}$/.test(r.id) || seen.has(r.id)) continue;
    seen.add(r.id);

    const lines = r.lines.map((l) => clean(l).replace(/\s+with verification$/i, "")).filter(Boolean);
    // Signed-in cards repeat the title (visible + screen-reader text), so dedupe.
    const content = [...new Set(lines)].filter((l) => !AGE_RE.test(l) && !NOISE_RE.test(l));

    const title = clean(r.title) || content[0] || "";
    const company = clean(r.company) || content.find((l) => l !== title) || "";
    const location = clean(r.location) || content.find((l) => l !== title && l !== company) || "";
    const age = clean(r.age) || lines.find((l) => AGE_RE.test(l)) || "";
    if (!title) continue;

    cards.push({
      job_id: r.id,
      title: title.replace(/\s+with verification$/i, ""),
      company,
      location,
      age_text: age,
      posted: /^\d{4}-\d{2}-\d{2}/.test(r.datetime ?? "") ? r.datetime!.slice(0, 10) : null,
      early_applicant: lines.some((l) => EARLY_RE.test(l)),
      url: canonicalUrl.replace("{job_id}", r.id),
      query,
      also_listed_in: [],
    });
  }
  return cards;
}
