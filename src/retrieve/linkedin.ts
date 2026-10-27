import { chromium, type BrowserContext, type Page } from "playwright";
import { BROWSER_PROFILE_DIR } from "../config.js";
import type { JobCard, SearchConfig, Window } from "../types.js";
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

export function searchUrl(config: SearchConfig, query: string, window: Window): string {
  return config.search.url_template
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

/** Scroll the page and any results pane a few times so lazily rendered cards load. */
async function loadMore(page: Page, rounds = 3): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await page.evaluate(() => {
      window.scrollTo(0, document.body.scrollHeight);
      document
        .querySelectorAll(".jobs-search-results-list, .scaffold-layout__list, .scaffold-layout__list > div")
        .forEach((el) => el.scrollTo(0, el.scrollHeight));
    });
    await pause(800, 1500);
  }
}

export async function retrieveQuery(
  page: Page,
  config: SearchConfig,
  query: string,
  window: Window,
): Promise<JobCard[] | null> {
  const url = searchUrl(config, query, window);
  for (let attempt = 0; attempt <= config.search.authwall_retries; attempt++) {
    if (attempt > 0) await pause(5000, 9000);
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
      await page.waitForSelector('a[href*="/jobs/view/"]', { timeout: 12_000 }).catch(() => undefined);
      if (isAuthwall(page.url())) continue;
      await loadMore(page);
      const raw = (await page.evaluate(EXTRACT_RAW_CARDS)) as RawCard[];
      const cards = parseRawCards(raw, query, config.search.canonical_job_url);
      if (cards.length > 0) return cards;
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
  descriptions: (urls: string[]) => Promise<Map<string, string>>;
  close: () => Promise<void>;
}

export async function retrieveAll(config: SearchConfig, window: Window, log = console.log): Promise<LinkedInRun> {
  const context = await openBrowser();
  const page = context.pages()[0] ?? (await context.newPage());
  const cards: JobCard[] = [];
  const notRetrieved: string[] = [];
  const queries = config.tracks.flatMap((t) => t.queries.map((q) => ({ track: t.id, q })));
  for (const [i, { track, q }] of queries.entries()) {
    log(`[${i + 1}/${queries.length}] Track ${track}: ${q}`);
    const found = await retrieveQuery(page, config, q, window);
    if (found) {
      log(`  ${found.length} cards`);
      cards.push(...found);
    } else {
      log("  not retrieved (sign-in wall or no results)");
      notRetrieved.push(q);
    }
    await pause(3000, 7000);
  }
  return {
    cards,
    not_retrieved: notRetrieved,
    descriptions: async (urls) => {
      const out = new Map<string, string>();
      for (const url of urls) {
        const text = await readPosting(page, url);
        if (text) out.set(url, text);
        await pause(2000, 5000);
      }
      return out;
    },
    close: () => context.close(),
  };
}
