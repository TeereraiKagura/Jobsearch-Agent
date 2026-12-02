import { createHash } from "node:crypto";
import type { BrowserContext } from "playwright";
import type { CareerSite, CareerSiteStatus, JobCard, SearchConfig } from "../types.js";
import type { Rejection } from "../rejections.js";
import { ageTextToDate } from "../window.js";

/**
 * Company career sites, read through what each one publishes: job feeds, sitemaps or
 * the public listing page. A site that refuses automated access is reported as
 * unavailable and left alone; nothing here tries to get around a block.
 */
const USER_AGENT = "JobSearchAgent/1.0 (personal job search)";
const MAX_PAGES = 10;
const MAX_DETAIL_PAGES = 150;

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One retry after a 429, waiting as long as the site asks (at most a minute). */
async function request(url: string, body?: unknown): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: { "User-Agent": USER_AGENT, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 429 && attempt === 0) {
      const wait = Math.min(Number(res.headers.get("retry-after")) || 30, 60);
      await pause(wait * 1000);
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}${res.status === 429 ? " (too many requests)" : ""}`);
    return res;
  }
}

/** The US and Canada are in scope; everything else is logged as rejected. */
export const inScopeCountry = (country: string) => /^(us|usa|ca|can|united states( of america)?|canada)$/i.test(country.trim());

interface Posting {
  id: string;
  title: string;
  location: string;
  url: string;
  posted?: string | null;
  age?: string;
  noDetail?: boolean;
  /** Outside the US and Canada: logged as rejected, never scored. */
  foreign?: boolean;
}

export function toCard(site: CareerSite, p: Posting, runDate: string): JobCard {
  return {
    job_id: `${site.type}-${site.name.toLowerCase().replace(/[^a-z0-9]+/g, "")}-${p.id}`,
    title: p.title.replace(/\s+/g, " ").trim(),
    company: site.name,
    location: p.location.replace(/\s+/g, " ").trim(),
    age_text: p.age ?? "",
    posted: p.posted?.slice(0, 10) ?? ageTextToDate(p.age ?? "", runDate),
    early_applicant: false,
    url: p.url,
    query: `career site: ${site.name}`,
    also_listed_in: [],
    source: "career",
    ...(p.noDetail ? { no_detail: true } : {}),
  };
}

// ---------- parsers (pure, tested with fixtures) ----------

/* eslint-disable @typescript-eslint/no-explicit-any */
export const parseSmartRecruiters = (json: any, company: string): Posting[] =>
  (json.content ?? []).map((j: any) => ({
    id: String(j.id),
    title: j.name,
    location: `${j.location?.fullLocation ?? ""}${j.location?.remote ? " (Remote)" : ""}`,
    url: `https://jobs.smartrecruiters.com/${company}/${j.id}`,
    posted: j.releasedDate,
    ...(j.location?.country && !inScopeCountry(j.location.country) ? { foreign: true } : {}),
  }));

export const parseGreenhouse = (json: any): Posting[] =>
  (json.jobs ?? []).map((j: any) => ({
    id: String(j.id),
    title: j.title,
    location: j.location?.name ?? "",
    url: j.absolute_url,
    posted: j.first_published ?? j.updated_at,
  }));

/**
 * Country of a Workday posting: the end of its location ("Pittsburgh - PA - US", "Toronto, Ontario,
 * Canada"), or of the first location in its URL when the posting has several.
 */
export function workdayCountry(locationsText: string, externalPath: string): string {
  const text = /^\d+ Locations$/i.test(locationsText) ? decodeURIComponent(externalPath.split("/")[2] ?? "") : locationsText;
  if (/United[ -]States$|(^|[^A-Za-z])US$/.test(text.trim())) return "us";
  if (/Canada$|(^|[^A-Za-z])CA$/.test(text.trim())) return "ca";
  return text;
}

/** Workday lists every country; keep the US and Canada unless the request was already filtered. */
export function parseWorkday(json: any, base: string, filtered: boolean): Posting[] {
  return (json.jobPostings ?? [])
    .filter((j: any) => j.title && j.externalPath)
    .map((j: any) => ({
      id: String(j.bulletFields?.[0] ?? j.externalPath),
      title: j.title,
      location: /^\d+ Locations$/i.test(j.locationsText ?? "")
        ? `${decodeURIComponent(String(j.externalPath).split("/")[2] ?? "").replace(/-+/g, " ")} (${j.locationsText})`
        : (j.locationsText ?? ""),
      url: `${base}${j.externalPath}`,
      age: j.postedOn ?? "",
      ...(filtered || inScopeCountry(workdayCountry(j.locationsText ?? "", String(j.externalPath))) ? {} : { foreign: true }),
    }));
}

export const parseLundbeck = (json: any): Posting[] =>
  (json.items ?? [])
    .map((j: any) => ({ id: String(j.id), title: j.title, location: `${j.location}, ${j.country}`, url: j.link, ...(inScopeCountry(j.country) ? {} : { foreign: true }) }));

/** Sitemap job URLs whose slug matches the site's terms. */
export function parseSitemapJobs(xml: string, terms: string[]): { id: string; url: string }[] {
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]!);
  return urls
    .filter((u) => /\/job\//.test(u) && terms.some((t) => u.toLowerCase().includes(t.toLowerCase().replace(/\s+/g, "-"))))
    .map((u) => ({ id: u.split("/").filter(Boolean).at(-1)!, url: u }));
}

export function parseJobPage(html: string): { title: string; posted: string | null; location: string; country: string } | null {
  const get = (k: string) => html.match(new RegExp(`"${k}"\\s*:\\s*"([^"]*)"`))?.[1] ?? "";
  const title = get("title");
  if (!title) return null;
  return { title, posted: get("datePosted") || null, location: [get("addressLocality"), get("addressRegion")].filter(Boolean).join(", "), country: get("addressCountry") };
}

/** Listing text of the form "Title" / "Location: X". The page has no per-job link or date. */
export function parseTitleLocationText(text: string, url: string): Posting[] {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const out: Posting[] = [];
  lines.forEach((l, i) => {
    const m = l.match(/^Location:\s*(.*)/i);
    const title = lines[i - 1];
    const location = m ? m[1] || lines[i + 1] : undefined;
    if (!m || !title || !location) return;
    out.push({ id: createHash("sha1").update(`${title}|${location}`).digest("hex").slice(0, 12), title, location, url, noDetail: true });
  });
  return out;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// ---------- fetchers ----------

async function fetchSite(site: CareerSite, context: BrowserContext | null, seen: Set<string>): Promise<{ postings: Posting[]; note?: string }> {
  const byId = new Map<string, Posting>();
  const add = (ps: Posting[]) => ps.forEach((p) => byId.has(p.id) || byId.set(p.id, p));
  const terms = site.terms?.length ? site.terms : [""];
  let note: string | undefined;

  switch (site.type) {
    case "smartrecruiters":
      // US and Canada first, so a page limit can only cost foreign ones, which are read for the rejection log.
      for (const t of terms) for (const country of ["country=us&", "country=ca&", ""]) {
        for (let page = 0; page < MAX_PAGES; page++) {
          const json = (await (await request(`https://api.smartrecruiters.com/v1/companies/${site.id}/postings?${country}limit=100&offset=${page * 100}&q=${encodeURIComponent(t)}`)).json()) as { totalFound: number };
          add(parseSmartRecruiters(json, site.id!));
          if ((page + 1) * 100 >= json.totalFound) break;
          if (page === MAX_PAGES - 1 && country) note = `"${t}" has more results than were read`;
          await pause(400);
        }
      }
      break;
    case "greenhouse":
      add(parseGreenhouse(await (await request(`https://boards-api.greenhouse.io/v1/boards/${site.id}/jobs`)).json()));
      break;
    case "workday": {
      const [host, tenant, board] = [site.url!, site.id!, site.board!];
      for (const t of terms) {
        for (let page = 0; page < MAX_PAGES; page++) {
          const json = (await (
            await request(`https://${host}/wday/cxs/${tenant}/${board}/jobs`, { appliedFacets: site.facets ?? {}, limit: 20, offset: page * 20, searchText: t })
          ).json()) as { total: number; jobPostings?: unknown[] };
          add(parseWorkday(json, `https://${host}/en-US/${board}`, Boolean(site.facets)));
          if ((json.jobPostings ?? []).length < 20) break;
          if (page === MAX_PAGES - 1) note = `"${t}" has more results than were read`;
          await pause(2000);
        }
      }
      break;
    }
    case "lundbeck":
      add(parseLundbeck(await (await request(site.url!)).json()));
      break;
    case "sitemap": {
      const all = parseSitemapJobs(await (await request(site.url!)).text(), site.terms ?? []);
      const prefix = toCard(site, { id: "", title: "", location: "", url: "" }, "2000-01-01").job_id;
      const jobs = all.filter((j) => !seen.has(prefix + j.id));
      if (jobs.length > MAX_DETAIL_PAGES) note = `${jobs.length - MAX_DETAIL_PAGES} matching postings left for the next run`;
      let failed = 0;
      for (const j of jobs.slice(0, MAX_DETAIL_PAGES)) {
        try {
          const page = parseJobPage(await (await request(j.url)).text());
          if (page) add([{ ...j, title: page.title, location: `${page.location}, ${page.country}`, posted: page.posted, ...(inScopeCountry(page.country) ? {} : { foreign: true }) }]);
        } catch {
          failed++;
        }
        await pause(700);
      }
      if (failed) note = `${failed} posting page(s) failed to load`;
      break;
    }
    case "ukg": {
      // UKG's robots rules allow the job-board page but not its data endpoint, so read the page.
      if (!context) throw new Error("needs the browser");
      const page = await context.newPage();
      try {
        const res = await page.goto(site.url!, { waitUntil: "domcontentloaded", timeout: 45_000 });
        if (res && !res.ok()) throw new Error(`HTTP ${res.status()}`);
        await page.waitForSelector('[data-automation="opportunity"]', { timeout: 20_000 });
        for (let i = 0; i < MAX_PAGES; i++) {
          const before = await page.locator('[data-automation="opportunity"]').count();
          const more = page.locator("#LoadMoreJobs, [data-automation='load-more-jobs-button']").first();
          if (!(await more.isVisible().catch(() => false))) break;
          await more.click({ timeout: 5000 }).catch(() => undefined);
          await page.waitForTimeout(2500);
          if ((await page.locator('[data-automation="opportunity"]').count()) === before) break;
        }
        const rows = (await page.evaluate(`[...document.querySelectorAll('[data-automation="opportunity"]')].map((o) => {
          const link = o.querySelector('[data-automation="job-title"]');
          const text = (s) => ((o.querySelector(s) || {}).textContent || "").trim();
          return { title: link ? link.textContent.trim() : "", href: link ? link.getAttribute("href") : "", date: text('[data-automation="opportunity-posted-date"]'), lines: o.innerText.split("\\n").map((l) => l.trim()).filter(Boolean) };
        })`)) as { title: string; href: string; date: string; lines: string[] }[];
        const shown = ((await page.evaluate("document.body.innerText")) as string).match(/Showing (\d+) of (\d+)/);
        if (shown && shown[1] !== shown[2]) note = `read ${shown[1]} of ${shown[2]} openings`;
        add(
          rows.filter((r) => r.title && r.href).map((r) => ({
            id: r.href.match(/opportunityId=([\w-]+)/)?.[1] ?? r.href,
            title: r.title,
            location: r.lines.find((l) => /, (USA|United States|CAN|Canada)$/.test(l)) ?? r.lines.find((l) => /^[A-Z][\w .'-]+, [A-Z]{2}\b/.test(l) && l !== r.title) ?? "United States",
            url: new URL(r.href, page.url()).href,
            posted: Number.isNaN(Date.parse(r.date)) ? null : new Date(Date.parse(`${r.date} UTC`)).toISOString(),
          })),
        );
      } finally {
        await page.close();
      }
      break;
    }
    case "page": {
      if (!context) throw new Error("needs the browser");
      const page = await context.newPage();
      try {
        const res = await page.goto(site.url!, { waitUntil: "domcontentloaded", timeout: 45_000 });
        if (res && !res.ok()) throw new Error(`HTTP ${res.status()}`);
        await page.waitForTimeout(5000);
        add(parseTitleLocationText((await page.evaluate("document.body.innerText")) as string, site.url!));
      } finally {
        await page.close();
      }
      break;
    }
    case "linkedin":
      break;
  }
  return { postings: [...byId.values()], note };
}

export async function retrieveCareerSites(
  config: SearchConfig,
  runDate: string,
  context: BrowserContext | null,
  log = console.log,
): Promise<{ cards: JobCard[]; status: CareerSiteStatus[]; rejected: Rejection[] }> {
  const rejected: Rejection[] = [];
  const cards: JobCard[] = [];
  const status: CareerSiteStatus[] = [];
  const seen = new Set(config.seen_job_ids);
  for (const site of config.career_sites ?? []) {
    if (site.type === "linkedin") {
      status.push({ name: site.name, found: null, note: "career site refuses automated access; covered by a LinkedIn company search instead" });
      continue;
    }
    try {
      const { postings, note } = await fetchSite(site, context, seen);
      const us = postings.filter((p) => !p.foreign);
      cards.push(...us.map((p) => toCard(site, p, runDate)));
      for (const p of postings) if (p.foreign) rejected.push({ card: toCard(site, p, runDate), stage: "outside US", reason: `outside the US and Canada: ${p.location}` });
      // A listing that parses to nothing usually means the page changed, so say so.
      const usOnly = site.facets ? "filtered by the site to a region; other countries aren't listed or logged" : undefined;
      const empty = postings.length === 0 && site.type !== "sitemap" ? "no openings read; check that the site hasn't changed" : undefined;
      status.push({ name: site.name, found: us.length, note: [note, empty, usOnly].filter(Boolean).join("; ") || undefined });
      log(`Career site ${site.name}: ${us.length} US/Canada openings, ${postings.length - us.length} elsewhere${note ? ` (${note})` : ""}`);
    } catch (err) {
      const message = (err as Error).message.split("\n")[0]!;
      status.push({ name: site.name, found: null, note: `not read: ${message}` });
      log(`Career site ${site.name}: not read (${message})`);
    }
  }
  return { cards, status, rejected };
}
