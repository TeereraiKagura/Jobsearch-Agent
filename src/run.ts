import fs from "node:fs";
import path from "node:path";
import { loadBrief, loadConfig, REPORTS_DIR, saveConfig } from "./config.js";
import { normalize } from "./normalize.js";
import { selectForReport } from "./rank.js";
import { machineReadable, renderReport, type ReportInput } from "./report.js";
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
    const norm = normalize(cards, config.seen_job_ids, window);
    const { kept, excluded } = screen(norm.fresh, config);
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
      if (!j) continue;
      if (j.exclude || !j.track) {
        excluded[j.exclude === "engineering" || j.exclude === "device_sales" || j.exclude === "finance" || j.exclude === "academic" ? j.exclude : "other"]++;
        continue;
      }
      scored.set(card.job_id, scoreJob(card, j, config, runDate, false));
    }

    // Deep read: open the full posting only for first-pass scores at or above the threshold,
    // best first, capped to keep runs short and page loads few.
    const deep = [...scored.values()]
      .filter((s) => s.score >= config.scoring.deep_read_threshold)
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
            excluded.other++;
          } else {
            scored.set(card.job_id, scoreJob(card, j, config, runDate, true));
          }
        }
      }
    }

    // Steps 6-7: rank, select, write
    const items = selectForReport([...scored.values()], config);
    const input: ReportInput = {
      window,
      source: `${source} · Scoring: ${opts.scorer === "claude" ? "Claude" : "rule-based"}`,
      retrieved: norm.retrieved,
      new_after_dedup: norm.fresh.length,
      excluded,
      not_retrieved: notRetrieved,
      items,
      unscored,
    };
    const report = renderReport(input, config);

    fs.mkdirSync(REPORTS_DIR, { recursive: true });
    const reportPath = path.join(REPORTS_DIR, `${runDate}.md`);
    fs.writeFileSync(reportPath, report, "utf8");
    fs.writeFileSync(path.join(REPORTS_DIR, `${runDate}.json`), JSON.stringify(machineReadable(input), null, 2), "utf8");
    log(`Report: ${reportPath} (${items.length} items)`);

    // Persist: the ledger only grows with IDs actually shown, and only on a real run.
    // If any query or posting was missed, last_run_date stays put so the next run's
    // window still covers them.
    if (!opts.dryRun) {
      const fresh = loadConfig();
      const ledger = new Set(fresh.seen_job_ids);
      for (const j of items) ledger.add(j.card.job_id);
      fresh.seen_job_ids = [...ledger].sort();
      const complete = notRetrieved.length === 0 && unscored === 0;
      if (complete) fresh.last_run_date = runDate;
      saveConfig(fresh);
      log(`Ledger: +${items.length} job IDs${complete ? `, last_run_date=${runDate}` : "; last_run_date kept (incomplete run)"}`);
    }
    return { reportPath, report, items };
  } finally {
    await browser?.close();
  }
}
