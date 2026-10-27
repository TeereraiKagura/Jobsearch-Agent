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

- **Code does what code can; Claude does judgement.** Seniority, location, freshness and differentiator points are computed in [`src/score/rules.ts`](src/score/rules.ts). Claude (`claude-opus-5-5`, structured outputs validated with Zod) supplies only track, track fit, qualification match, which differentiators apply, employer signal and the one-line why/gap. The report stores the breakdown, so any score can be audited.
- **No fabrication by construction.** Items only come from pages the browser loaded. Claude results for job IDs it wasn't given are discarded. In web-search fallback, a posting is kept only if its URL appears in the actual search results.
- **Idempotent.** `seen_job_ids` in `search-config.json` is the ledger, so re-runs are safe. `last_run_date` only advances when every query was retrieved and every posting scored. After a partial run, the next window still covers what was missed.
- **Degrades gracefully.** A sign-in wall is retried once, then the query is listed under "Not retrieved". If the browser can't start, the run falls back to web search and says so in the report header.
- **Read-only.** The agent never applies, messages, signs in or submits anything. Sign-in is done by hand in a visible browser (`npm run login`).
- **Tuned by config, not code.** Queries, weights, tiers, exclusions and schedule live in `data/search-config.json`.

## Setup

```bash
npm install
cp examples/search-config.example.json data/search-config.json
cp examples/candidate-brief.example.md data/candidate-brief.md
cp .env.example .env
```

Then add `ANTHROPIC_API_KEY` to `.env`. Fill in `data/candidate-brief.md`, which is sent with every scoring call. The browser is your installed Chrome by default.

LinkedIn's public search often hits a sign-in wall. Signing in improves coverage:

```bash
npm run login
```

## Usage

| Command | What it does |
|---|---|
| `npm run run` | Full run: retrieve, score, write `reports/<date>.md` and `.json`, update the ledger |
| `npm run run -- --dry-run` | Same, but leaves `search-config.json` untouched |
| `npm run run -- --web` | Skip the browser and use web search only |
| `npm run retrieve -- --query "Clinical AI"` | Retrieval only (no Claude calls). Checks that LinkedIn still parses |
| `npm run schedule` | Long-running scheduler using the config's days, time and timezone |
| `npm test` | Unit tests for windowing, parsing, de-dup, screening, scoring, ranking, report format |

For unattended runs on Windows, Task Scheduler can call `npm run run` directly instead of keeping `npm run schedule` open. The computer must be on and online at run time.

## Scoring rubric

| Criterion | Max | Source |
|---|---|---|
| Track fit | 25 | Claude |
| Qualification match | 25 | Claude (against the brief's known gaps) |
| Differentiator leverage | 15 | Claude flags, points from config |
| Seniority realism | 10 | Code (title) |
| Location & logistics | 10 | Code (location, remote flag) |
| Freshness & competition | 10 | Code (posted date, early-applicant badge) |
| Employer signal | 5 | Claude |

Tiers: ★ Top pick ≥ 75 · Strong 60–74 · Worth a look 45–59 · Stretch < 45 (Tracks A–C only, max 5). A role that hard-requires something the candidate can't have (e.g. an active US medical licence) is tiered Stretch and flagged, not dropped.

## Caveats

LinkedIn's terms prohibit automated access. This tool keeps volume low (one page per query, a few runs a week, randomized delays) and is read-only, but running it on a signed-in account is at your own risk. Page markup changes over time. If `npm run retrieve` stops finding cards, update the selectors in [`src/retrieve/linkedin.ts`](src/retrieve/linkedin.ts).
