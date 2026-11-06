import type { Differentiators, JobCard, Judgement, ScoreBreakdown, ScoredJob, SearchConfig, Tier, TrackId } from "../types.js";
import { daysBetween } from "../window.js";

/**
 * The rubric criteria that can be read straight off the posting. Kept in code so
 * every score is recomputable; Claude only supplies the judgement criteria.
 */

export function seniorityRealism(title: string): number {
  if (/\b(vice president|vp|svp|evp|executive director|chief|c-suite|cmo|cso|ceo|coo)\b/i.test(title)) return 3;
  if (/\b(senior director|sr\.? director|principal|head of)\b/i.test(title)) return 6;
  return 10;
}

const STATE_ABBR: Record<string, string> = {
  "new jersey": "NJ",
  "new york": "NY",
  pennsylvania: "PA",
  virginia: "VA",
  illinois: "IL",
};

export function locationLogistics(location: string, remote: boolean | null, config: SearchConfig): number {
  const loc = location.toLowerCase();
  if (remote === true || /\bremote\b/.test(loc)) return 10;
  // DC is listed as a hub, so check hubs before "Virginia"/"New York" style matches.
  if (config.scoring.hub_locations.some((h) => loc.includes(h.toLowerCase()))) return 7;
  for (const place of config.scoring.preferred_locations_full_score) {
    const p = place.toLowerCase();
    if (p === "remote") continue;
    const abbr = STATE_ABBR[p];
    if (loc.includes(p) || (abbr && new RegExp(`,\\s*${abbr}\\b`, "i").test(location))) return 10;
  }
  return 5;
}

export function freshness(posted: string | null, runDate: string, earlyApplicant: boolean): number {
  const age = posted ? Math.max(daysBetween(posted, runDate), 0) : 7;
  const base = age <= 2 ? 10 : age <= 5 ? 7 : age <= 10 ? 4 : 0;
  return Math.min(base + (earlyApplicant ? 2 : 0), 10);
}

export function differentiatorLeverage(d: Differentiators, config: SearchConfig): number {
  const pts = Object.entries(config.scoring.differentiators)
    .filter(([k]) => d[k as keyof Differentiators])
    .reduce((sum, [, v]) => sum + v, 0);
  return Math.min(pts, config.scoring.weights.differentiator_leverage ?? 15);
}

const clamp = (n: number, max: number) => Math.min(Math.max(Math.round(n), 0), max);

export function tierFor(score: number, config: SearchConfig, forceStretch = false): Tier {
  const t = config.scoring.tiers;
  if (forceStretch) return "stretch";
  if (score >= t.top_pick) return "top_pick";
  if (score >= t.strong) return "strong";
  if (score >= t.worth_a_look) return "worth_a_look";
  return "stretch";
}

export function scoreJob(card: JobCard, j: Judgement, config: SearchConfig, runDate: string, deepRead: boolean): ScoredJob {
  const w = config.scoring.weights;
  const breakdown: ScoreBreakdown = {
    track_fit: clamp(j.track_fit, w.track_fit ?? 25),
    qualification_match: clamp(j.qualification_match, w.qualification_match ?? 25),
    differentiator_leverage: differentiatorLeverage(j.differentiators, config),
    seniority_realism: seniorityRealism(card.title),
    // A merged role can be applied to in any of its locations, so the best one counts.
    location_logistics: Math.max(...[card.location, ...card.also_listed_in].map((l) => locationLogistics(l, j.remote, config))),
    freshness_competition: freshness(card.posted, runDate, card.early_applicant),
    employer_signal: clamp(j.employer_signal, w.employer_signal ?? 5),
  };
  const score = Object.values(breakdown).reduce((a, b) => a + b, 0);
  const gap = j.hard_requirement_gap ? `Stretch: ${j.hard_requirement_gap}${j.gap && j.gap !== "none" ? `; ${j.gap}` : ""}` : j.gap;
  return {
    card,
    track: j.track as TrackId,
    score,
    breakdown,
    tier: tierFor(score, config, Boolean(j.hard_requirement_gap)),
    why: j.why,
    gap: gap || "none",
    deep_read: deepRead,
  };
}
