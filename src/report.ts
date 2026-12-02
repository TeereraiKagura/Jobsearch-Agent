import type { ExclusionCounts } from "./screen.js";
import { allJobIds } from "./normalize.js";
import { rejectedName } from "./rejections.js";
import type { CareerSiteStatus, QueryCoverage, ScoredJob, SearchConfig, TrackId, Window } from "./types.js";
import { daysBetween } from "./window.js";

export interface ReportInput {
  window: Window;
  source: string;
  retrieved: number;
  new_after_dedup: number;
  excluded: ExclusionCounts;
  not_retrieved: string[];
  items: ScoredJob[];
  /** Postings that couldn't be scored (API failure); reported, never shown as items. */
  unscored: number;
  /** Every scored job, best first, including those cut from the report. Defaults to items. */
  all_scored?: ScoredJob[];
  coverage?: QueryCoverage[];
  career_sites?: CareerSiteStatus[];
  rejected_count?: number;
}

export interface MachineReadable {
  run_date: string;
  new_job_ids: string[];
  items: {
    job_id: string;
    track: TrackId;
    score: number;
    tier: string;
    title: string;
    company: string;
    location: string;
    posted: string | null;
    url: string;
    also_listed: { job_id: string; url: string; location: string }[];
    why: string;
    gap: string;
    breakdown: ScoredJob["breakdown"];
  }[];
}

const TRACK_HEADINGS: Record<TrackId, string> = {
  A: "Track A — Clinical AI / Health Tech",
  B: "Track B — Healthcare VC / Innovation",
  C: "Track C — Technology Commercialization",
  D: "Track D — Neuroscience Medical / Commercial",
  E: "Track E — Health Tech / Tech Sales",
  F: "Track F — Life Sciences Consulting",
};

const cell = (s: string) => s.replace(/\|/g, "/").replace(/\s+/g, " ").trim();

export function ageLabel(posted: string | null, runDate: string): string {
  if (!posted) return "?";
  const d = Math.max(daysBetween(posted, runDate), 0);
  return d === 0 ? "<1d" : `${d}d`;
}

const scoreLabel = (j: ScoredJob) => `${j.score}${j.tier === "top_pick" ? " ★" : j.tier === "stretch" ? " (stretch)" : ""}`;

/** Location for reading: each merged listing links to its own posting. */
function location(j: ScoredJob): string {
  const others = j.card.merged_jobs ?? [];
  return others.length ? `${j.card.location} (also: ${others.map((m) => `[${m.location}](${m.url})`).join("; ")})` : j.card.location;
}

export const fullListName = (runDate: string) => `${runDate}-all.md`;

export function machineReadable(input: ReportInput): MachineReadable {
  return {
    run_date: input.window.run_date,
    new_job_ids: input.items.flatMap((j) => allJobIds(j.card)),
    items: input.items.map((j) => ({
      job_id: j.card.job_id,
      track: j.track,
      score: j.score,
      tier: j.tier,
      title: j.card.title,
      company: j.card.company,
      location: j.card.location,
      posted: j.card.posted,
      url: j.card.url,
      also_listed: j.card.merged_jobs ?? [],
      why: j.why,
      gap: j.gap,
      breakdown: j.breakdown,
    })),
  };
}

/** Patterns computed from the items themselves, so nothing here can be invented. */
function notes(input: ReportInput, config: SearchConfig): string[] {
  const out: string[] = [];
  const byCompany = new Map<string, number>();
  for (const j of input.items) byCompany.set(j.card.company, (byCompany.get(j.card.company) ?? 0) + 1);
  const multi = [...byCompany.entries()].filter(([c, n]) => c && n >= 2).sort((a, b) => b[1] - a[1]);
  if (multi.length) out.push(`Hiring in clusters: ${multi.map(([c, n]) => `${c} (${n} roles)`).join(", ")}.`);
  for (const t of config.tracks) {
    const items = input.items.filter((j) => j.track === t.id);
    const stars = items.filter((j) => j.tier === "top_pick").length;
    if (items.length) out.push(`${t.name}: ${items.length} new${stars ? `, ${stars} ★` : ""}.`);
  }
  const deep = input.items.filter((j) => j.deep_read).length;
  if (deep) out.push(`${deep} postings were opened in full to confirm requirements (first-pass score ≥ ${config.scoring.deep_read_threshold}).`);
  if (input.unscored) out.push(`${input.unscored} postings couldn't be scored this run (API error) and will be retried next run.`);
  return out;
}

/** Every scored job, best first, so nothing the report cut is lost once the window moves on. */
export function renderFullList(input: ReportInput): string {
  const scored = input.all_scored ?? input.items;
  const shown = new Set(input.items.map((j) => j.card.job_id));
  const lines = [
    `# All scored jobs — ${input.window.run_date}`,
    `${scored.length} scored · ${shown.size} shown in the report · ${scored.length - shown.size} not shown. Jobs not shown aren't marked as seen, but may fall outside the next run's window.`,
    "",
    "| # | Score | Track | In report | Role | Company | Location | Age | Why it fits | Main gap |",
    "|---|---|---|---|---|---|---|---|---|---|",
  ];
  scored.forEach((j, i) =>
    lines.push(
      `| ${i + 1} | ${scoreLabel(j)} | ${j.track} | ${shown.has(j.card.job_id) ? "yes" : "no"} | [${cell(j.card.title)}](${j.card.url}) | ${cell(j.card.company)} | ${cell(location(j))} | ${ageLabel(j.card.posted, input.window.run_date)} | ${cell(j.why)} | ${cell(j.gap)} |`,
    ),
  );
  return lines.join("\n") + "\n";
}

function coverageSummary(coverage: QueryCoverage[]): string {
  const cut = coverage.filter((c) => !c.reached_end).length;
  return `Coverage: ${cut} of ${coverage.length} searches stopped before the end of LinkedIn's results, so postings may be missing (details below)`;
}

export function renderReport(input: ReportInput, config: SearchConfig): string {
  const { window: w, excluded: x } = input;
  const totalExcluded = Object.values(x).reduce((a, b) => a + b, 0);
  const scored = (input.all_scored ?? input.items).length;
  const lines: string[] = [
    `# Job Search Report — ${w.run_date}`,
    `Window: postings since ${w.since} (${w.days} days) · Source: ${input.source}`,
    `Retrieved ${input.retrieved} · New after de-dup ${input.new_after_dedup} · Excluded ${totalExcluded} (engineering ${x.engineering}, device sales ${x.device_sales}, finance ${x.finance}, academic ${x.academic}, other ${x.other})`,
    `Scored ${scored} · Shown ${input.items.length} · Not shown ${scored - input.items.length} (all scored jobs: [${fullListName(w.run_date)}](${fullListName(w.run_date)}))`,
    `Not retrieved: ${input.not_retrieved.length ? input.not_retrieved.map((q) => `\`${q}\``).join("; ") : "none"}`,
    ...(input.rejected_count === undefined ? [] : [`Rejected: ${input.rejected_count} jobs, each with its reason, in [${rejectedName(w.run_date)}](${rejectedName(w.run_date)})`]),
    ...(input.career_sites?.length ? [`Career sites: ${input.career_sites.filter((s) => s.found !== null).length} of ${input.career_sites.length} read directly (details below)`] : []),
    ...(input.coverage?.length ? [coverageSummary(input.coverage)] : []),
    "",
    "## ★ Top 5 this run",
  ];

  const top = input.items.filter((j) => j.tier !== "stretch").slice(0, 5);
  if (!top.length) lines.push("No new postings cleared the bar this run.");
  top.forEach((j, i) => {
    lines.push(
      `${i + 1}. [${j.card.title} — ${j.card.company}](${j.card.url}) · ${location(j)} · ${ageLabel(j.card.posted, w.run_date)} · ${scoreLabel(j)}  `,
      `   Why: ${j.why} · Gap: ${j.gap}`,
    );
  });

  for (const t of config.tracks) {
    lines.push("", `## ${TRACK_HEADINGS[t.id] ?? t.name}`);
    const items = input.items.filter((j) => j.track === t.id);
    if (!items.length) {
      lines.push("No new postings this run.");
      continue;
    }
    lines.push("| # | Score | Role | Company | Location | Age | Why it fits | Main gap |", "|---|---|---|---|---|---|---|---|");
    items.forEach((j, i) =>
      lines.push(
        `| ${i + 1} | ${scoreLabel(j)} | [${cell(j.card.title)}](${j.card.url}) | ${cell(j.card.company)} | ${cell(location(j))} | ${ageLabel(j.card.posted, w.run_date)} | ${cell(j.why)} | ${cell(j.gap)} |`,
      ),
    );
  }

  lines.push("", "## Notes");
  for (const n of notes(input, config)) lines.push(`- ${n}`);
  lines.push("- Next step: pick the roles to apply for and tailor the CV and cover letter to each (mirror the posting's language, most relevant bullets first, real gaps named briefly).");

  if (input.career_sites?.length) {
    lines.push("", "## Career sites", "| Company | US/Canada openings read | Note |", "|---|---|---|");
    for (const s of input.career_sites) lines.push(`| ${cell(s.name)} | ${s.found ?? "**not read**"} | ${cell(s.note ?? "")} |`);
  }

  if (input.coverage?.length) {
    lines.push("", "## Search coverage", "| Search | Loaded | LinkedIn's estimate | Reached the end |", "|---|---|---|---|");
    for (const c of input.coverage) lines.push(`| ${cell(c.query)} | ${c.loaded} | ${cell(c.estimate ?? "unknown")} | ${c.reached_end ? "yes" : "**no**"} |`);
  }

  lines.push("", "## Machine-readable", "```json", JSON.stringify(machineReadable(input)), "```", "");
  return lines.join("\n");
}
