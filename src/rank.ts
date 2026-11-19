import type { ScoredJob, SearchConfig } from "./types.js";

const MAX_STRETCH = 5;

/** Score desc, then freshness (newer first), then track priority (A > B > C > D). */
export function compareJobs(a: ScoredJob, b: ScoredJob, config: SearchConfig): number {
  if (b.score !== a.score) return b.score - a.score;
  const pa = a.card.posted ?? "";
  const pb = b.card.posted ?? "";
  if (pa !== pb) return pb.localeCompare(pa);
  const prio = (t: string) => config.tracks.find((x) => x.id === t)?.priority ?? 99;
  return prio(a.track) - prio(b.track);
}

/**
 * Step 6: rank and cap. Stretch items only for tracks other than D, at most 5. Every ★ item
 * is shown even if that pushes past the cap.
 */
export function selectForReport(jobs: ScoredJob[], config: SearchConfig): ScoredJob[] {
  const sorted = [...jobs].sort((a, b) => compareJobs(a, b, config));
  const cap = config.search.max_report_items;
  // 0 (or less) means no caps at all: every scored job, stretch and Track D included.
  if (cap <= 0) return sorted;
  const out: ScoredJob[] = [];
  let stretch = 0;
  for (const j of sorted) {
    if (j.tier === "stretch") {
      if (j.track === "D" || stretch >= MAX_STRETCH) continue;
      stretch++;
    }
    if (out.length >= cap && j.tier !== "top_pick") continue;
    out.push(j);
  }
  return out;
}
