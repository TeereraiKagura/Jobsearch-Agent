import fs from "node:fs";
import path from "node:path";
import { loadBrief, loadConfig, REPORTS_DIR, saveConfig } from "./config.js";
import { allJobIds, normalize } from "./normalize.js";
import { compareJobs, selectForReport } from "./rank.js";
import { fullListName, machineReadable, renderFullList, renderReport, type ReportInput } from "./report.js";
import { rejectedName, renderRejections, type Rejection } from "./rejections.js";
import { retrieveCareerSites } from "./retrieve/careers.js";
import { retrieveAll, type LinkedInRun } from "./retrieve/linkedin.js";
import { retrieveViaWebSearch } from "./retrieve/websearch.js";
import { RuleJudge } from "./score/heuristics.js";
import { Judge, MODEL } from "./score/judge.js";
import { scoreJob } from "./score/rules.js";
import { screen } from "./screen.js";
import type { JobCard, ScoredJob } from "./types.js";
import { planWindow, todayIn } from "./window.js";

export interface RunOptions {
  /** "browser" falls back to web search if the browser can't start; "web" skips the browser. */
  source?: "browser" | "web";
  /** "rules" (free, default) or "claude" (needs ANTHROPIC_API_KEY). */
  scorer?: "rules" | "claude";
  /** Write the report but leave search-config.json (ledger, last_run_date) untouched. */
  dryRun?: boolean;
  runDate?: string;
  log?: (msg: string) => void;
}

export interface RunResult {
  reportPath: string;
  report: string;
  items: ScoredJob[];
}

const EXCLUSION_REASONS: Record<string, string> = {
  engineering: "engineering: software, ML or data engineering title",
  device_sales: "device sales: device field-sales title",
  finance: "finance: banking or trading title",
  academic: "academic: faculty, postdoc or lecturer title",
  non_us: "outside the US and Canada, and not remote",
  off_target: "off target: title matches no target title or search phrase, or the posting has no health or tech context",
};
const exclusionReason = (exclude: string | null) => EXCLUSION_REASONS[exclude ?? "off_target"] ?? String(exclude);

export async function runSearch(opts: RunOptions = {}): Promise<RunResult> {
  const log = opts.log ?? console.log;
  const config = loadConfig();
  const brief = loadBrief();
  const runDate = opts.runDate ?? todayIn(config.schedule.timezone);
  const window = planWindow(config, runDate);
  log(`Run ${runDate}: window ${window.days} day(s) since ${window.since} (f_TPR=${window.recency_code})`);

  // Step 2: retrieve
  let browser: LinkedInRun | null = null;
  let cards: JobCard[];
  let notRetrieved: string[];
  let source: ReportInput["source"];
  if (opts.source !== "web") {
    try {
      browser = await retrieveAll(config, window, log);
    } catch (err) {
      log(`Browser unavailable (${(err as Error).message.split("\n")[0]}); falling back to web search.`);
    }
  }
  if (browser) {
    ({ cards, not_retrieved: notRetrieved } = browser);
    source = "LinkedIn via browser";
  } else if (process.env.ANTHROPIC_API_KEY) {
    ({ cards, not_retrieved: notRetrieved } = await retrieveViaWebSearch(config, window, log));
    source = "web search fallback";
  } else {
    throw new Error("Browser unavailable and no ANTHROPIC_API_KEY for the web-search fallback; nothing retrieved.");
  }

  try {
    // Steps 3-4: normalize, de-dup, rule-based screen
    // Career-site cards come first, so a merged role links to the company's own posting.
    const careers = await retrieveCareerSites(config, runDate, browser?.context ?? null, log);
    const norm = normalize([...careers.cards, ...cards], config.seen_job_ids, window, config.search.max_career_age_days);
    const screened = screen(norm.fresh, config);
    const { kept, excluded } = screened;
    const rejected: Rejection[] = [...careers.rejected, ...norm.rejected, ...screened.rejected];
    log(`Retrieved ${norm.retrieved}, new ${norm.fresh.length}, rule-excluded ${norm.fresh.length - kept.length}`);

    // Step 5: first-pass score from title + snippet
    const judge = opts.scorer === "claude" ? new Judge(config, brief) : new RuleJudge(config, brief);
    log(`Scoring: ${opts.scorer === "claude" ? `Claude (${MODEL})` : "rule-based"}`);
    const judgements = await judge.judge(kept);
    const unscored = kept.length - judgements.size;
    if (kept.length && !judgements.size) throw new Error("Scoring failed for every posting; check ANTHROPIC_API_KEY and the log above.");

    const scored = new Map<string, ScoredJob>();
    for (const card of kept) {
      const j = judgements.get(card.job_id);
      if (!j) {
        rejected.push({ card, stage: "not scored", reason: "scoring failed; retried next run" });
        continue;
      }
      if (j.exclude || !j.track) {
        rejected.push({ card, stage: "scoring", reason: exclusionReason(j.exclude) });
        excluded[j.exclude === "engineering" || j.exclude === "device_sales" || j.exclude === "finance" || j.exclude === "academic" ? j.exclude : "other"]++;
        continue;
      }
      scored.set(card.job_id, scoreJob(card, j, config, runDate, false));
    }

    // Deep read: open the full posting only for first-pass scores at or above the threshold,
    // best first, capped to keep runs short and page loads few.
    const deep = [...scored.values()]
      .filter((s) => s.score >= config.scoring.deep_read_threshold && !s.card.no_detail)
      .sort((a, b) => b.score - a.score)
      .slice(0, config.search.max_deep_reads ?? 40)
      .map((s) => s.card);
    if (deep.length && browser) {
      log(`Deep-reading ${deep.length} postings`);
      const descriptions = await browser.descriptions(deep.map((c) => c.url));
      const withText = deep.filter((c) => descriptions.has(c.url));
      if (withText.length) {
        const rescored = await judge.judge(withText, descriptions);
        for (const card of withText) {
          const j = rescored.get(card.job_id);
          if (!j) continue;
          if (j.exclude || !j.track) {
            scored.delete(card.job_id);
            rejected.push({ card, stage: "full posting", reason: exclusionReason(j.exclude) });
            excluded.other++;
          } else {
            scored.set(card.job_id, scoreJob(card, j, config, runDate, true));
          }
        }
      }
    }

    // Steps 6-7: rank, select, write
    const allScored = [...scored.values()].sort((a, b) => compareJobs(a, b, config));
    const items = selectForReport(allScored, config);
    const shown = new Set(items.map((j) => j.card.job_id));
    for (const j of allScored) if (!shown.has(j.card.job_id)) rejected.push({ card: j.card, stage: "report limit", reason: `scored ${j.score}; cut by the report limit` });
    const input: ReportInput = {
      window,
      source: `${source} · Scoring: ${opts.scorer === "claude" ? "Claude" : "rule-based"}`,
      retrieved: norm.retrieved,
      new_after_dedup: norm.fresh.length,
      excluded,
      not_retrieved: notRetrieved,
      items,
      unscored,
      all_scored: allScored,
      coverage: browser?.coverage,
      career_sites: careers.status,
      rejected_count: rejected.length,
    };
    const report = renderReport(input, config);

    fs.mkdirSync(REPORTS_DIR, { recursive: true });
    const reportPath = path.join(REPORTS_DIR, `${runDate}.md`);
    fs.writeFileSync(reportPath, report, "utf8");
    fs.writeFileSync(path.join(REPORTS_DIR, `${runDate}.json`), JSON.stringify(machineReadable(input), null, 2), "utf8");
    fs.writeFileSync(path.join(REPORTS_DIR, fullListName(runDate)), renderFullList(input), "utf8");
    fs.writeFileSync(path.join(REPORTS_DIR, rejectedName(runDate)), renderRejections(rejected), "utf8");
    log(`Report: ${reportPath} (${items.length} of ${allScored.length} scored jobs)`);

    // Persist: the ledger only grows with IDs actually shown, and only on a real run.
    // If any query or posting was missed, last_run_date stays put so the next run's
    // window still covers them.
    if (!opts.dryRun) {
      const fresh = loadConfig();
      const ledger = new Set(fresh.seen_job_ids);
      const shownIds = items.flatMap((j) => allJobIds(j.card));
      for (const id of shownIds) ledger.add(id);
      fresh.seen_job_ids = [...ledger].sort();
      const complete = notRetrieved.length === 0 && unscored === 0;
      if (complete) fresh.last_run_date = runDate;
      saveConfig(fresh);
      log(`Ledger: +${shownIds.length} job IDs${complete ? `, last_run_date=${runDate}` : "; last_run_date kept (incomplete run)"}`);
    }
    return { reportPath, report, items };
  } finally {
    await browser?.close();
  }
}
