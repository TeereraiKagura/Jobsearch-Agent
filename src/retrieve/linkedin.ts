import { chromium, type BrowserContext, type Page } from "playwright";
import { BROWSER_PROFILE_DIR } from "../config.js";
import type { JobCard, QueryCoverage, SearchConfig, Window } from "../types.js";
import { parseRawCards, type RawCard } from "./parse.js";

/**
 * Persistent profile so a LinkedIn sign-in done by hand (`npm run login`) is reused.
 * Uses the installed Chrome by default (no browser download); set
 * JOB_AGENT_BROWSER_CHANNEL="" to use Playwright's bundled Chromium instead.
 */
export async function openBrowser(headless = true): Promise<BrowserContext> {
  const channel = process.env.JOB_AGENT_BROWSER_CHANNEL ?? "chrome";
  return chromium.launchPersistentContext(BROWSER_PROFILE_DIR, {
    headless,
    ...(channel ? { channel } : {}),
    viewport: { width: 1280, height: 900 },
    locale: "en-US",
  });
}

export function searchUrl(config: SearchConfig, query: string, window: Window, location = "United States"): string {
  return config.search.url_template
    .replace("{location}", encodeURIComponent(location))
    .replace("{query}", encodeURIComponent(query))
    .replace("{recency}", window.recency_code);
}

const pause = (minMs: number, maxMs: number) =>
  new Promise((r) => setTimeout(r, minMs + Math.random() * (maxMs - minMs)));

const isAuthwall = (url: string) => /\/(authwall|login|checkpoint|uas\/login)/.test(url);

/**
 * Runs inside the page: the brief's extraction script, plus LinkedIn's card selectors
 * when present. Kept as a plain-JS string because tsx rewrites named inner functions
 * with a helper that doesn't exist in the browser.
 */
const EXTRACT_RAW_CARDS = `(() => {
  const pick = (root, sel) => (root && root.querySelector(sel) && root.querySelector(sel).textContent.trim()) || undefined;
  const seen = new Set();
  const out = [];
  document.querySelectorAll('a[href*="/jobs/view/"]').forEach((a) => {
    const m = a.href.match(/(\\d{8,})/);
    if (!m || seen.has(m[1])) return;
    seen.add(m[1]);
    const card = a.closest("li") || a.parentElement;
    const time = card && card.querySelector("time");
    out.push({
      id: m[1],
      lines: ((card && card.innerText) || "").split("\\n"),
      title: pick(card, ".base-search-card__title, .job-card-list__title, .job-card-list__title--link strong"),
      company: pick(card, ".base-search-card__subtitle, .artdeco-entity-lockup__subtitle"),
      location: pick(card, ".job-search-card__location, .job-card-container__metadata-wrapper li, .artdeco-entity-lockup__caption li"),
      datetime: (time && time.getAttribute("datetime")) || undefined,
      age: (time && time.textContent.trim()) || undefined,
    });
  });
  return out;
})()`;

/** Scroll the page and any results pane, press "See more jobs" if shown, and report whether the list ended. */
const LOAD_MORE_ROUND = `(() => {
  window.scrollTo(0, document.body.scrollHeight);
  document
    .querySelectorAll(".jobs-search-results-list, .scaffold-layout__list, .scaffold-layout__list > div")
    .forEach((el) => el.scrollTo(0, el.scrollHeight));
  const more = document.querySelector('button.infinite-scroll-cards__show-more-button, button[aria-label="See more jobs"]');
  if (more && more.offsetParent !== null && !more.disabled) more.click();
  const end = document.querySelector(".see-more-jobs__viewed-all");
  return !!(end && end.offsetParent !== null);
})()`;

const RESULT_ESTIMATE = `(() => {
  const el = document.querySelector(".results-context-header__job-count, .jobs-search-results-list__subtitle");
  return el ? el.textContent.trim() : null;
})()`;

export interface QueryResult {
  cards: JobCard[];
  coverage: QueryCoverage;
}

/**
 * Load results until the list ends, nothing new appears for 2 rounds, or the round
 * limit. Cards are collected every round, so a sign-in wall partway through keeps
 * what already loaded.
 */
async function loadCards(page: Page, maxRounds: number): Promise<{ raw: RawCard[]; reachedEnd: boolean }> {
  const byId = new Map<string, RawCard>();
  const collect = async () => {
    for (const r of (await page.evaluate(EXTRACT_RAW_CARDS)) as RawCard[]) if (!byId.has(r.id)) byId.set(r.id, r);
  };
  let reachedEnd = false;
  let stale = 0;
  try {
    await collect();
    for (let i = 0; i < maxRounds && stale < 2 && !reachedEnd; i++) {
      const before = byId.size;
      reachedEnd = (await page.evaluate(LOAD_MORE_ROUND)) as boolean;
      await pause(1200, 2200);
      if (isAuthwall(page.url())) break;
      await collect();
      stale = byId.size === before ? stale + 1 : 0;
    }
  } catch (err) {
    if (!byId.size) throw err;
  }
  return { raw: [...byId.values()], reachedEnd };
}

export async function retrieveQuery(
  page: Page,
  config: SearchConfig,
  query: string,
  window: Window,
  location?: string,
): Promise<QueryResult | null> {
  const url = searchUrl(config, query, window, location);
  for (let attempt = 0; attempt <= config.search.authwall_retries; attempt++) {
    if (attempt > 0) await pause(5000, 9000);
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
      await page.waitForSelector('a[href*="/jobs/view/"]', { timeout: 12_000 }).catch(() => undefined);
      if (isAuthwall(page.url())) continue;
      const estimate = (await page.evaluate(RESULT_ESTIMATE)) as string | null;
      const { raw, reachedEnd } = await loadCards(page, config.search.max_scroll_rounds ?? 8);
      const cards = parseRawCards(raw, query, config.search.canonical_job_url);
      if (cards.length > 0) {
        return { cards, coverage: { query: location && location !== "United States" ? `${query} [${location}]` : query, loaded: cards.length, estimate, reached_end: reachedEnd } };
      }
    } catch (err) {
      console.warn(`  ! ${(err as Error).message.split("\n")[0]}`);
    }
  }
  return null;
}

/** Step 3 "deep read": the posting's description text, for confirming requirements. */
export async function readPosting(page: Page, url: string): Promise<string | null> {
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
    if (isAuthwall(page.url())) return null;
    if (!/linkedin\.com/.test(url)) {
      await page.waitForTimeout(4000);
      const body = (await page.evaluate("(document.querySelector('main, [role=main]') || document.body).innerText")) as string;
      return body.trim().slice(0, 12_000) || null;
    }
    await page.waitForSelector(".show-more-less-html__markup, .description__text, .jobs-description__content, #job-details", { timeout: 10_000 }).catch(() => undefined);
    const text = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>(".show-more-less-html__markup, .description__text, .jobs-description__content, #job-details");
      const criteria = document.querySelector<HTMLElement>(".description__job-criteria-list, .job-details-jobs-unified-top-card__job-insight");
      return [criteria?.innerText ?? "", el?.innerText ?? ""].join("\n").trim();
    });
    return text ? text.slice(0, 12_000) : null;
  } catch {
    return null;
  }
}

export interface LinkedInRun {
  cards: JobCard[];
  not_retrieved: string[];
  coverage: QueryCoverage[];
  descriptions: (urls: string[]) => Promise<Map<string, string>>;
  context: BrowserContext;
  close: () => Promise<void>;
}

export async function retrieveAll(config: SearchConfig, window: Window, log = console.log): Promise<LinkedInRun> {
  const context = await openBrowser();
  const page = context.pages()[0] ?? (await context.newPage());
  const cards: JobCard[] = [];
  const notRetrieved: string[] = [];
  const coverage: QueryCoverage[] = [];
  const base: { track: string; q: string }[] = [
    ...config.tracks.flatMap((t) => t.queries.map((q) => ({ track: `Track ${t.id}`, q }))),
    ...(config.career_sites ?? []).flatMap((s) => (s.linkedin_query ? [{ track: "Watchlist", q: s.linkedin_query }] : [])),
  ];
  // Each location is a separate search, so Canada gets its own results instead of sharing the US limit.
  const queries = (config.search.locations ?? ["United States"]).flatMap((location) => base.map((x) => ({ ...x, location })));
  for (const [i, { track, q, location }] of queries.entries()) {
    log(`[${i + 1}/${queries.length}] ${track} (${location}): ${q}`);
    const found = await retrieveQuery(page, config, q, window, location);
    if (found) {
      log(`  ${found.cards.length} cards${found.coverage.reached_end ? "" : ` (stopped before the end; LinkedIn estimates ${found.coverage.estimate ?? "unknown"})`}`);
      cards.push(...found.cards);
      coverage.push(found.coverage);
    } else {
      log("  not retrieved (sign-in wall or no results)");
      notRetrieved.push(location === "United States" ? q : `${q} [${location}]`);
    }
    await pause(3000, 7000);
  }
  return {
    cards,
    not_retrieved: notRetrieved,
    coverage,
    descriptions: async (urls) => {
      const out = new Map<string, string>();
      for (const url of urls) {
        const text = await readPosting(page, url);
        if (text) out.set(url, text);
        await pause(2000, 5000);
      }
      return out;
    },
    context,
    close: () => context.close(),
  };
}
