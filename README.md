# Job Search Agent

A scheduled agent that finds newly posted jobs for one candidate, screens and scores them against a written candidate brief, and writes a ranked report. It runs Mon/Wed/Fri, only ever shows a posting once, and every score can be recomputed by hand.

```
Scheduler (Mon/Wed/Fri 07:00, config timezone)
  └─ Retrieve     Playwright → LinkedIn search per query and location (US, Canada)
                  + company career sites (job feeds, sitemaps, listing pages)
  └─ Normalize    canonical links · drop seen IDs · merge multi-city duplicates · drop out-of-window
  └─ Screen       title-pattern exclusions, then rule-based (or Claude) judgement
  └─ Score        rubric: criteria in code + judged criteria → total 0–100
  └─ Deep read    open full postings scoring ≥ 60, re-score with the description
  └─ Rank/report  reports/YYYY-MM-DD.md + .json + -all.md + -rejected.csv · append shown IDs to the ledger
```

## Design choices

- **Free by default.** Scoring is rule-based ([`src/score/heuristics.ts`](src/score/heuristics.ts)) and uses only data the project already has:
  - **Track fit:** the target-title bullets under each `### Track X` in the brief (core title → 25), then the quoted phrases in the track's search queries (→ 18), then two or more distinctive track words (→ 10). Track D is capped at 10, except CNS MSL roles (a CNS term in the title, or an MSL role at a company marked `cns` in `career_sites`), which get the full 25.
  - **Qualification match:** `known_gaps` keywords in the title or posting. A gap costs 10 points when its sentence says "required" or "must", and 5 otherwise. An MD or physician request adds 5. A licence, PharmD-only or RN-only hard requirement makes the posting a flagged Stretch.
  - **Differentiators and remote status:** keyword rules over the posting.
  - **Employer signal:** companies the brief says were already applied to score 5, recruiters and job boards score 1, everyone else 3.
- **Optional Claude scoring.** `--scorer claude` swaps the judgement criteria for Claude (`claude-opus-5-5`, Zod-validated structured outputs). It needs `ANTHROPIC_API_KEY` and costs API credits. Either way, seniority, location and freshness are computed in [`src/score/rules.ts`](src/score/rules.ts), and the report stores each score's breakdown so it can be audited.
- **No fabrication by construction.** Items only come from pages the browser loaded. With Claude scoring, results for job IDs it wasn't given are discarded. In web-search fallback, a posting is kept only if its URL appears in the actual search results.
- **Idempotent.** `seen_job_ids` in `search-config.json` is the ledger, so re-runs are safe. `last_run_date` only advances when every query was retrieved and every posting scored. After a partial run, the next window still covers what was missed.
- **One row per role.** The same role at one company across territories or levels ("MSL - Bone Health - NY", "Senior MSL - Bone Health - Eastern MA, RI") becomes one row, with a link to each listing. It scores on its best location, and every merged job ID goes in the ledger.
- **Nothing is cut silently.** The report header counts scored, shown and not-shown jobs, and `reports/<date>-all.md` lists every scored job. Jobs that aren't shown stay out of the ledger, but can age out of the next run's window.
- **Company career sites, read the way each publishes them.** `career_sites` in the config lists companies checked directly: SmartRecruiters and Greenhouse job feeds, Workday job boards, Amgen's sitemap and posting pages, UKG job-board pages (read in the browser, as their robots rules allow), and a recruiter's listing page. Requests identify the app honestly, slow down and retry once when a site says "too many requests", and a site that refuses automated access isn't worked around; it gets a LinkedIn company search instead (`linkedin_query`). Career-site roles are included up to `max_career_age_days` old (60), since many are still open, and a role found on both LinkedIn and the company site is one row linking to the company.
- **Every rejection is explained.** `reports/<date>-rejected.csv` lists each retrieved job that isn't in the report, with the stage and reason: already seen, outside the US and Canada, too old, title exclusion (naming the pattern), off target, or cut by the report limit.
- **US and Canada.** `search.locations` lists the LinkedIn locations, each searched separately so one country doesn't use up the other's results. Canadian roles are scored normally but flagged "Canada: check work authorization".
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

Fill in `data/candidate-brief.md`. Its track bullet lists drive rule-based scoring. Edit `career_sites` in the config to choose which companies are checked directly. An API key in `.env` is only needed for `--scorer claude` or the web-search fallback. The browser is your installed Chrome by default.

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
| `npm run retrieve -- --query "Clinical AI" --location Canada` | Retrieval only (no Claude calls). Checks that LinkedIn still parses |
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

Career sites change their markup and limits too: the report's "Career sites" table says when a site couldn't be read or returned nothing, which usually means its page changed. SmartRecruiters' robots file disallows general crawlers; its public job feed is used here at low volume.

LinkedIn's terms prohibit automated access. This tool keeps volume low (one page per query, a few runs a week, randomized delays) and is read-only, but running it on a signed-in account is at your own risk. Page markup changes over time. If `npm run retrieve` stops finding cards, update the selectors in [`src/retrieve/linkedin.ts`](src/retrieve/linkedin.ts).
