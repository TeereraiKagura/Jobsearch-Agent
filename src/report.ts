import type { ExclusionCounts } from "./screen.js";
import type { ScoredJob, SearchConfig, TrackId, Window } from "./types.js";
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
};

const cell = (s: string) => s.replace(/\|/g, "/").replace(/\s+/g, " ").trim();

export function ageLabel(posted: string | null, runDate: string): string {
  if (!posted) return "?";
  const d = Math.max(daysBetween(posted, runDate), 0);
  return d === 0 ? "<1d" : `${d}d`;
}

const scoreLabel = (j: ScoredJob) => `${j.score}${j.tier === "top_pick" ? " ★" : j.tier === "stretch" ? " (stretch)" : ""}`;

function location(j: ScoredJob): string {
  return j.card.also_listed_in.length ? `${j.card.location} (also: ${j.card.also_listed_in.join("; ")})` : j.card.location;
}

export function machineReadable(input: ReportInput): MachineReadable {
  return {
    run_date: input.window.run_date,
    new_job_ids: input.items.map((j) => j.card.job_id),
    items: input.items.map((j) => ({
      job_id: j.card.job_id,
      track: j.track,
      score: j.score,
      tier: j.tier,
      title: j.card.title,
      company: j.card.company,
      location: location(j),
      posted: j.card.posted,
      url: j.card.url,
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

export function renderReport(input: ReportInput, config: SearchConfig): string {
  const { window: w, excluded: x } = input;
  const totalExcluded = Object.values(x).reduce((a, b) => a + b, 0);
  const lines: string[] = [
    `# Job Search Report — ${w.run_date}`,
    `Window: postings since ${w.since} (${w.days} days) · Source: ${input.source}`,
    `Retrieved ${input.retrieved} · New after de-dup ${input.new_after_dedup} · Excluded ${totalExcluded} (engineering ${x.engineering}, device sales ${x.device_sales}, finance ${x.finance}, academic ${x.academic}, other ${x.other})`,
    `Not retrieved: ${input.not_retrieved.length ? input.not_retrieved.map((q) => `\`${q}\``).join("; ") : "none"}`,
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

  lines.push("", "## Machine-readable", "```json", JSON.stringify(machineReadable(input)), "```", "");
  return lines.join("\n");
}
