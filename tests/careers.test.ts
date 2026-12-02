import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { normalize } from "../src/normalize.js";
import { renderRejections } from "../src/rejections.js";
import { parseGreenhouse, parseJobPage, parseLundbeck, parseSitemapJobs, parseSmartRecruiters, parseTitleLocationText, parseWorkday, toCard } from "../src/retrieve/careers.js";
import { RuleJudge } from "../src/score/heuristics.js";
import { screen } from "../src/screen.js";
import { planWindow } from "../src/window.js";
import { card, config } from "./helpers.js";

const brief = fs.readFileSync(new URL("../examples/candidate-brief.example.md", import.meta.url), "utf8");
const judge = new RuleJudge(config(), brief);
const w = planWindow({ ...config(), last_run_date: "2026-11-23" }, "2026-11-24");

describe("career-site parsers", () => {
  it("SmartRecruiters", () => {
    expect(parseSmartRecruiters({ content: [{ id: "1", name: "Medical Science Liaison", releasedDate: "2026-11-23T11:48:43Z", location: { fullLocation: "Orlando, FL, United States", remote: true } }] }, "AbbVie")).toEqual([
      { id: "1", title: "Medical Science Liaison", location: "Orlando, FL, United States (Remote)", url: "https://jobs.smartrecruiters.com/AbbVie/1", posted: "2026-11-23T11:48:43Z" },
    ]);
  });
  it("Greenhouse uses the first-published date", () => {
    expect(parseGreenhouse({ jobs: [{ id: 5, title: "MSL", location: { name: "United States" }, absolute_url: "u", first_published: "2026-10-12", updated_at: "2026-11-13" }] })[0]).toMatchObject({ id: "5", posted: "2026-10-12" });
  });
  it("Workday keeps US postings and names the first of several locations", () => {
    const json = { jobPostings: [
      { title: "MSL", externalPath: "/job/Israel---IL/MSL_R1", locationsText: "Israel - IL", postedOn: "Posted 26 Days Ago", bulletFields: ["R1"] },
      { title: "MSL", externalPath: "/job/Titusville-New-Jersey-United-States/MSL_R2", locationsText: "2 Locations", postedOn: "Posted Yesterday", bulletFields: ["R2"] },
    ] };
    const [abroad, home] = parseWorkday(json, "https://x", false);
    expect(abroad).toMatchObject({ id: "R1", foreign: true });
    expect([home]).toEqual([{ id: "R2", title: "MSL", location: "Titusville New Jersey United States (2 Locations)", url: "https://x/job/Titusville-New-Jersey-United-States/MSL_R2", age: "Posted Yesterday" }]);
    expect(parseWorkday(json, "https://x", true).some((p) => p.foreign)).toBe(false);
  });
  it("Lundbeck keeps US postings", () => {
    expect(parseLundbeck({ items: [{ id: "1", title: "A", link: "l", location: "Shanghai, N/A", country: "China" }, { id: "2", title: "B", link: "m", location: "Boise, ID", country: "United States" }] }).filter((p) => !p.foreign)).toEqual([{ id: "2", title: "B", location: "Boise, ID, United States", url: "m" }]);
  });
  it("sitemap and job page", () => {
    const xml = "<loc>https://c/en/oncologymedicalscienceliaison</loc><loc>https://c/en/job/west-palm-beach/senior-medical-science-liaison-x/87/103</loc><loc>https://c/en/job/a/accountant/87/104</loc>";
    expect(parseSitemapJobs(xml, ["liaison"])).toEqual([{ id: "103", url: "https://c/en/job/west-palm-beach/senior-medical-science-liaison-x/87/103" }]);
    expect(parseJobPage('{"title":"Sr MSL","datePosted":"2026-11-23","addressLocality":"West Palm Beach","addressRegion":"Florida","addressCountry":"United States of America"}')).toEqual({ title: "Sr MSL", posted: "2026-11-23", location: "West Palm Beach, Florida", country: "United States of America" });
  });
  it("title/location listing text", () => {
    const text = "Open Positions\nMSL/Sr. MSL - Mid-Atlantic\nLocation: Philadelphia, PA\nCategory: Medical Affairs";
    expect(parseTitleLocationText(text, "u")[0]).toMatchObject({ title: "MSL/Sr. MSL - Mid-Atlantic", location: "Philadelphia, PA", noDetail: true });
  });
  it("makes stable cards with a date from age text", () => {
    const site = { name: "Johnson & Johnson", type: "workday" as const };
    expect(toCard(site, { id: "R2", title: "MSL", location: "X", url: "u", age: "Posted 30+ Days Ago" }, "2026-11-24")).toMatchObject({ job_id: "workday-johnsonjohnson-R2", posted: "2026-10-25", source: "career" });
    expect(toCard(site, { id: "R3", title: "MSL", location: "X", url: "u", age: "Posted Yesterday" }, "2026-11-24").posted).toBe("2026-11-23");
  });
});

describe("career-site window", () => {
  it("keeps older open roles, up to the limit, unlike LinkedIn cards", () => {
    const { fresh, rejected } = normalize(
      [
        card({ job_id: "c1", title: "Career role", posted: "2026-10-12", source: "career" }),
        card({ job_id: "c2", title: "Stale role", posted: "2026-08-01", source: "career" }),
        card({ job_id: "l1", title: "LinkedIn role", posted: "2026-10-12" }),
        card({ job_id: "s1", title: "Seen role", posted: "2026-11-24" }),
      ],
      ["s1"],
      w,
    );
    expect(fresh.map((c) => c.job_id)).toEqual(["c1"]);
    expect(rejected.map((r) => [r.card.job_id, r.stage])).toEqual([["s1", "already seen"], ["c2", "too old"], ["l1", "too old"]]);
  });
  it("a role on both LinkedIn and the company site is one row linking to the company", () => {
    const { fresh } = normalize([card({ job_id: "career", posted: "2026-11-23", source: "career", url: "https://company" }), card({ job_id: "li", posted: "2026-11-24" })], [], w);
    expect(fresh).toHaveLength(1);
    expect(fresh[0]).toMatchObject({ url: "https://company", merged_jobs: [{ job_id: "li" }] });
  });
});

describe("CNS MSL scoring", () => {
  const fit = (title: string, company = "Acme Pharma") => judge.judgeOne(card({ title, company })).track_fit;
  it("CNS titles get full track fit; other MSL roles stay at 10", () => {
    expect(fit("Senior Medical Science Liaison, Neuropsychiatry")).toBe(25);
    expect(fit("MSL, Psychiatry (Dallas, TX)")).toBe(25);
    expect(fit("Medical Science Liaison - Oncology")).toBe(10);
    expect(fit("Medical Science Liaison, Neuro-Oncology")).toBe(10);
    expect(fit("Medical Science Liaison, Neuroendocrine Tumors")).toBe(10);
  });
  it("any MSL role at a CNS-only company counts", () => {
    expect(fit("(Senior) Medical Science Liaison - Atlanta, GA", "Compass Pathways")).toBe(25);
    expect(fit("(Senior) Medical Science Liaison - Atlanta, GA", "Compass Health Center")).toBe(10);
    expect(fit("Medical Science Liaison", "AbbVie")).toBe(10);
  });
});

describe("new title groups", () => {
  it("thought leader liaison and commercial strategy consulting are on target", () => {
    expect(judge.judgeOne(card({ title: "Thought Leader Liaison - Texas or West Coast", company: "Compass Pathways" }))).toMatchObject({ track: "D", exclude: null });
    expect(judge.judgeOne(card({ title: "Senior Consultant, Commercial Strategy", company: "Trinity Life Sciences" }))).toMatchObject({ track: "F", track_fit: 25, exclude: null });
  });
});

describe("rejection log", () => {
  it("names the title pattern that excluded a job", () => {
    expect(screen([card({ title: "Data Engineer" })], config()).rejected[0]).toMatchObject({ stage: "title exclusion", reason: 'engineering: title contains "Data Engineer"' });
  });
  it("writes spreadsheet-safe CSV", () => {
    const out = renderRejections([{ card: card({ title: '=HYPERLINK("x")' }), stage: "scoring", reason: "off target" }]);
    expect(out).toContain('"scoring","off target","\'=HYPERLINK(""x"")"');
  });
});

describe("Canada is in scope on career sites", () => {
  it("Workday country from location or URL", async () => {
    const { workdayCountry, parseWorkday } = await import("../src/retrieve/careers.js");
    expect(workdayCountry("Pittsburgh - PA - US", "")).toBe("us");
    expect(workdayCountry("San Diego - CA - US", "")).toBe("us");
    expect(workdayCountry("Toronto - ON - CA", "")).toBe("ca");
    expect(workdayCountry("Toronto, Ontario, Canada", "")).toBe("ca");
    expect(workdayCountry("2 Locations", "/job/Titusville-New-Jersey-United-States/x")).toBe("us");
    const json = { jobPostings: [
      { title: "MSL", externalPath: "/job/Toronto/MSL_R1", locationsText: "Toronto, Ontario, Canada", bulletFields: ["R1"] },
      { title: "MSL", externalPath: "/job/Israel/MSL_R2", locationsText: "Israel - IL", bulletFields: ["R2"] },
    ] };
    expect(parseWorkday(json, "https://x", false).map((p) => [p.id, Boolean(p.foreign)])).toEqual([["R1", false], ["R2", true]]);
  });
  it("SmartRecruiters and Lundbeck keep Canada", async () => {
    const { parseSmartRecruiters, parseLundbeck } = await import("../src/retrieve/careers.js");
    const sr = parseSmartRecruiters({ content: [{ id: "1", name: "MSL", location: { fullLocation: "Montreal, QC, Canada", country: "ca" } }, { id: "2", name: "MSL", location: { fullLocation: "Johannesburg, GP, South Africa", country: "za" } }] }, "AbbVie");
    expect(sr.map((p) => Boolean(p.foreign))).toEqual([false, true]);
    expect(parseLundbeck({ items: [{ id: "1", title: "A", link: "l", location: "Montreal, QC", country: "Canada" }] })[0]!.foreign).toBeUndefined();
  });
  it("LinkedIn searches each location separately", async () => {
    const { searchUrl } = await import("../src/retrieve/linkedin.js");
    const cfg = config();
    const w = planWindow({ ...cfg, last_run_date: "2026-12-01" }, "2026-12-02");
    expect(searchUrl(cfg, "MSL", w, "Canada")).toContain("location=Canada&");
    expect(searchUrl(cfg, "MSL", w)).toContain("location=United%20States&");
    expect(cfg.search.locations).toEqual(["United States", "Canada"]);
  });
});
