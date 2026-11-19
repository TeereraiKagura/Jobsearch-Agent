# Job Search Agent

A scheduled agent that finds newly posted jobs for one candidate, screens and scores them against a written candidate brief, and writes a ranked report. It runs Mon/Wed/Fri, only ever shows a posting once, and every score can be recomputed by hand.

```
Scheduler (Mon/Wed/Fri 07:00, config timezone)
  └─ Retrieve     Playwright → LinkedIn search URL per query   (fallback: Claude web search)
  └─ Normalize    canonical links · drop seen IDs · merge multi-city duplicates · drop out-of-window
  └─ Screen       title-pattern exclusions (code) + judgement exclusions (Claude)
  └─ Score        rubric: 4 criteria in code, 3 judged by Claude → total 0–100
  └─ Deep read    open full postings scoring ≥ 60, re-score with the description
  └─ Rank/report  reports/YYYY-MM-DD.md + .json · append shown IDs to the ledger
```

## Design choices

- **Free by default.** Scoring is rule-based ([`src/score/heuristics.ts`](src/score/heuristics.ts)) and uses only data the project already has:
  - **Track fit:** the target-title bullets under each `### Track X` in the brief (core title → 25), then the quoted phrases in the track's search queries (→ 18), then two or more distinctive track words (→ 10). Track D is capped at 10, per the rubric.
  - **Qualification match:** `known_gaps` keywords in the title or posting. A gap costs 10 points when its sentence says "required" or "must", and 5 otherwise. An MD or physician request adds 5. A licence, PharmD-only or RN-only hard requirement makes the posting a flagged Stretch.
  - **Differentiators and remote status:** keyword rules over the posting.
  - **Employer signal:** companies the brief says were already applied to score 5, recruiters and job boards score 1, everyone else 3.
- **Optional Claude scoring.** `--scorer claude` swaps the judgement criteria for Claude (`claude-opus-5-5`, Zod-validated structured outputs). It needs `ANTHROPIC_API_KEY` and costs API credits. Either way, seniority, location and freshness are computed in [`src/score/rules.ts`](src/score/rules.ts), and the report stores each score's breakdown so it can be audited.
- **No fabrication by construction.** Items only come from pages the browser loaded. With Claude scoring, results for job IDs it wasn't given are discarded. In web-search fallback, a posting is kept only if its URL appears in the actual search results.
- **Idempotent.** `seen_job_ids` in `search-config.json` is the ledger, so re-runs are safe. `last_run_date` only advances when every query was retrieved and every posting scored. After a partial run, the next window still covers what was missed.
- **One row per role.** The same role at one company across territories or levels ("MSL - Bone Health - NY", "Senior MSL - Bone Health - Eastern MA, RI") becomes one row, with a link to each listing. It scores on its best location, and every merged job ID goes in the ledger.
- **Nothing is cut silently.** The report header counts scored, shown and not-shown jobs, and `reports/<date>-all.md` lists every scored job. Jobs that aren't shown stay out of the ledger, but can age out of the next run's window.
- **Coverage is reported.** A "Search coverage" table shows how many results each search loaded against LinkedIn's estimate, and whether it reached the end.
- **Degrades gracefully.** A sign-in wall is retried once, then the query is listed under "Not retrieved". If the browser can't start and an API key is set, the run falls back to Claude web search and says so in the report header.
- **Read-only.** The agent never applies, messages, signs in or submits anything. Sign-in is done by hand in a visible browser (`npm run login`).
- **Tuned by config, not code.** Queries, weights, tiers, exclusions and schedule live in `data/search-config.json`.

## Setup

```bash
npm install
cp examples/search-config.example.json data/search-config.json
cp examples/candidate-brief.example.md data/candidate-brief.md
cp .env.example .env
```

Fill in `data/candidate-brief.md`. Its track bullet lists drive rule-based scoring. An API key in `.env` is only needed for `--scorer claude` or the web-search fallback. The browser is your installed Chrome by default.

LinkedIn's public search often hits a sign-in wall. Signing in improves coverage:

```bash
npm run login
```

## Usage

| Command | What it does |
|---|---|
| `npm run run` | Full run: retrieve, score, write `reports/<date>.md` and `.json`, update the ledger |
| `npm run run -- --dry-run` | Same, but leaves `search-config.json` untouched |
| `npm run run -- --scorer claude` | Score with Claude instead of rules (needs an API key) |
| `npm run run -- --web` | Skip the browser and use Claude web search only (needs an API key) |
| `npm run retrieve -- --query "Clinical AI"` | Retrieval only (no Claude calls). Checks that LinkedIn still parses |
| `npm run schedule` | Long-running scheduler using the config's days, time and timezone |
| `npm test` | Unit tests for windowing, parsing, de-dup, screening, scoring, ranking, report format |

For unattended runs on Windows, Task Scheduler can call `npm run run` directly instead of keeping `npm run schedule` open. The computer must be on and online at run time.

## Scoring rubric

| Criterion | Max | Source |
|---|---|---|
| Track fit | 25 | Rules (brief titles, query phrases) or Claude |
| Qualification match | 25 | Rules (known-gap keywords) or Claude |
| Differentiator leverage | 15 | Keyword flags or Claude flags; points from config |
| Seniority realism | 10 | Code (title) |
| Location & logistics | 10 | Code (location, remote flag) |
| Freshness & competition | 10 | Code (posted date, early-applicant badge) |
| Employer signal | 5 | Rules (applied-to list, recruiter names) or Claude |

Tiers: ★ Top pick ≥ 75 · Strong 60–74 · Worth a look 45–59 · Stretch < 45 (not Track D, max 5). The report shows the top `max_report_items` (40 by default); set it to `0` to show every scored job with no caps. A role that hard-requires something the candidate can't have (e.g. an active US medical licence) is tiered Stretch and flagged, not dropped.

## Caveats

**Results are incomplete by nature.** Signed-out LinkedIn search stopped at 60 postings per search in testing, however far the page was scrolled, and results aren't strictly newest-first. A broad search can therefore miss most of a large hiring batch: in one test, a broad MSL search found 0 of 13 Amgen bone health roles, while adding the company name found all 13.

LinkedIn's terms prohibit automated access. This tool keeps volume low (one page per query, a few runs a week, randomized delays) and is read-only, but running it on a signed-in account is at your own risk. Page markup changes over time. If `npm run retrieve` stops finding cards, update the selectors in [`src/retrieve/linkedin.ts`](src/retrieve/linkedin.ts).
