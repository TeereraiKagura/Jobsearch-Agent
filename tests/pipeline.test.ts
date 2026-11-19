import { describe, expect, it } from "vitest";
import { allJobIds, baseTitle, normalize } from "../src/normalize.js";
import { selectForReport } from "../src/rank.js";
import { machineReadable, renderFullList, renderReport } from "../src/report.js";
import { parseRawCards } from "../src/retrieve/parse.js";
import { idForUrl } from "../src/retrieve/websearch.js";
import { cronFor } from "../src/scheduler.js";
import { emptyCounts, ruleExclusion, screen } from "../src/screen.js";
import { freshness, locationLogistics, scoreJob, seniorityRealism } from "../src/score/rules.js";
import { ageTextToDate, planWindow } from "../src/window.js";
import { card, config, judgement } from "./helpers.js";

const CANON = "https://www.linkedin.com/jobs/view/{job_id}";

describe("planWindow", () => {
  it("uses days since last run and the smallest covering recency code", () => {
    const w = planWindow({ ...config(), last_run_date: "2026-10-24" }, "2026-10-27");
    expect(w).toEqual({ run_date: "2026-10-27", since: "2026-10-24", days: 3, recency_code: "r432000" });
  });
  it("defaults to 7 days and clamps to [1, 14]", () => {
    expect(planWindow(config(), "2026-10-27").days).toBe(7);
    expect(planWindow({ ...config(), last_run_date: "2026-10-27" }, "2026-10-27").recency_code).toBe("r86400");
    const long = planWindow({ ...config(), last_run_date: "2026-08-01" }, "2026-10-27");
    expect([long.days, long.recency_code]).toEqual([14, "r1209600"]);
  });
});

describe("ageTextToDate", () => {
  it("converts LinkedIn age text", () => {
    expect(ageTextToDate("3 hours ago", "2026-10-27")).toBe("2026-10-27");
    expect(ageTextToDate("2 days ago", "2026-10-27")).toBe("2026-10-25");
    expect(ageTextToDate("Reposted 1 week ago", "2026-10-27")).toBe("2026-10-20");
    expect(ageTextToDate("", "2026-10-27")).toBeNull();
  });
});

describe("parseRawCards", () => {
  it("prefers selector fields (guest markup)", () => {
    const [c] = parseRawCards(
      [{ id: "4483200001", lines: ["Clinical AI Lead", "Acme", "Boston, MA", "Be an early applicant", "2 days ago"], title: "Clinical AI Lead", company: "Acme", location: "Boston, MA", datetime: "2026-10-25" }],
      "q",
      CANON,
    );
    expect(c).toMatchObject({ title: "Clinical AI Lead", company: "Acme", location: "Boston, MA", posted: "2026-10-25", early_applicant: true, url: "https://www.linkedin.com/jobs/view/4483200001" });
  });
  it("falls back to innerText lines and skips noise and duplicate titles (signed-in markup)", () => {
    const [c] = parseRawCards(
      [{ id: "4483200002", lines: ["Medical Director, AI", "Medical Director, AI with verification", "Promoted", "Neuro Co", "United States (Remote)", "1 day ago", "Easy Apply"] }],
      "q",
      CANON,
    );
    expect(c).toMatchObject({ title: "Medical Director, AI", company: "Neuro Co", location: "United States (Remote)", age_text: "1 day ago" });
  });
  it("drops non-numeric and duplicate IDs", () => {
    const raw = [
      { id: "123", lines: ["x"] },
      { id: "4483200003", lines: ["A", "B", "C"] },
      { id: "4483200003", lines: ["A", "B", "C"] },
    ];
    expect(parseRawCards(raw, "q", CANON)).toHaveLength(1);
  });
});

describe("normalize", () => {
  const w = planWindow({ ...config(), last_run_date: "2026-10-24" }, "2026-10-27");
  it("drops seen IDs and postings older than the window", () => {
    const r = normalize([card({ job_id: "1" }), card({ job_id: "2", title: "Other" }), card({ job_id: "3", title: "Old", posted: "2026-10-01" })], ["1"], w);
    expect(r.fresh.map((c) => c.job_id)).toEqual(["2"]);
    expect([r.retrieved, r.already_seen, r.too_old]).toEqual([3, 1, 1]);
  });
  it("merges the same role at the same company across cities", () => {
    const r = normalize([card({ job_id: "1", location: "New York, NY" }), card({ job_id: "2", location: "Boston, MA", early_applicant: true })], [], w);
    expect(r.fresh).toHaveLength(1);
    expect(r.fresh[0]).toMatchObject({ job_id: "1", also_listed_in: ["Boston, MA"], early_applicant: true });
  });
});

describe("screen", () => {
  it("excludes by title pattern and counts by category", () => {
    const cfg = config();
    expect(ruleExclusion(card({ title: "Senior Machine Learning Engineer" }), cfg)).toBe("engineering");
    expect(ruleExclusion(card({ title: "Clinical Specialist - Neurovascular, Houston" }), cfg)).toBe("device_sales");
    expect(ruleExclusion(card({ title: "Equity Research Associate, Biotech" }), cfg)).toBe("finance");
    expect(ruleExclusion(card({ title: "Assistant Professor of Psychiatry" }), cfg)).toBe("academic");
    expect(ruleExclusion(card({ title: "Clinical AI Specialist" }), cfg)).toBeNull();
    const { kept, excluded } = screen([card(), card({ title: "Data Engineer" })], cfg);
    expect(kept).toHaveLength(1);
    expect(excluded).toEqual({ ...emptyCounts(), engineering: 1 });
  });
});

describe("rule-based criteria", () => {
  const cfg = config();
  it("seniority", () => {
    expect(seniorityRealism("Clinical Product Manager")).toBe(10);
    expect(seniorityRealism("Senior Director, Medical Affairs")).toBe(6);
    expect(seniorityRealism("VP, Clinical AI")).toBe(3);
  });
  it("location", () => {
    expect(locationLogistics("United States (Remote)", null, cfg)).toBe(10);
    expect(locationLogistics("Princeton, NJ", null, cfg)).toBe(10);
    expect(locationLogistics("Washington, DC", null, cfg)).toBe(7);
    expect(locationLogistics("Cambridge, MA", null, cfg)).toBe(7);
    expect(locationLogistics("Austin, TX", null, cfg)).toBe(5);
    expect(locationLogistics("Austin, TX", true, cfg)).toBe(10);
  });
  it("freshness", () => {
    expect(freshness("2026-10-26", "2026-10-27", false)).toBe(10);
    expect(freshness("2026-10-23", "2026-10-27", true)).toBe(9);
    expect(freshness("2026-10-19", "2026-10-27", false)).toBe(4);
  });
  it("sums to a recomputable score and forces Stretch on hard requirements", () => {
    const s = scoreJob(card(), judgement(), cfg, "2026-10-27", false);
    // 25 + 20 + 4 + 10 (seniority) + 10 (NY) + 10 (1 day) + 3
    expect(s.score).toBe(82);
    expect(s.tier).toBe("top_pick");
    const hard = scoreJob(card(), judgement({ hard_requirement_gap: "active US medical licence" }), cfg, "2026-10-27", false);
    expect(hard.tier).toBe("stretch");
    expect(hard.gap).toMatch(/^Stretch: active US medical licence/);
  });
});

describe("selectForReport", () => {
  const cfg = config();
  const scored = (id: string, over: Parameters<typeof judgement>[0], c: Parameters<typeof card>[0] = {}) =>
    scoreJob(card({ job_id: id, ...c }), judgement({ job_id: id, ...over }), cfg, "2026-10-27", false);

  it("sorts by score, then freshness, then track priority", () => {
    const a = scored("1", { track: "B" });
    const b = scored("2", { track: "A" });
    const c = scored("3", { track: "A", track_fit: 10 });
    expect(selectForReport([c, a, b], cfg).map((j) => j.card.job_id)).toEqual(["2", "1", "3"]);
  });
  it("keeps at most 5 stretch items and none from Track D", () => {
    const low = Array.from({ length: 8 }, (_, i) => scored(`s${i}`, { track_fit: 0, qualification_match: 0 }));
    const d = scored("d", { track: "D", track_fit: 0, qualification_match: 0 });
    const out = selectForReport([...low, d], cfg);
    expect(out).toHaveLength(5);
    expect(out.every((j) => j.track !== "D")).toBe(true);
  });
});

describe("renderReport", () => {
  it("renders the fixed format with machine-readable JSON", () => {
    const cfg = config();
    const w = planWindow({ ...cfg, last_run_date: "2026-10-24" }, "2026-10-27");
    const item = scoreJob(card(), judgement(), cfg, "2026-10-27", true);
    const md = renderReport(
      { window: w, source: "LinkedIn via browser", retrieved: 10, new_after_dedup: 4, excluded: { ...emptyCounts(), engineering: 2 }, not_retrieved: [], items: [item], unscored: 0 },
      cfg,
    );
    expect(md).toContain("# Job Search Report — 2026-10-27");
    expect(md).toContain("Window: postings since 2026-10-24 (3 days) · Source: LinkedIn via browser");
    expect(md).toContain("Excluded 2 (engineering 2, device sales 0, finance 0, academic 0, other 0)");
    expect(md).toContain("Not retrieved: none");
    expect(md).toContain("1. [Clinical AI Specialist — Acme Health](https://www.linkedin.com/jobs/view/4500000001)");
    expect(md).toContain("| 1 | 82 ★ | [Clinical AI Specialist](https://www.linkedin.com/jobs/view/4500000001) |");
    const json = JSON.parse(md.split("```json\n")[1]!.split("\n```")[0]!);
    expect(json.new_job_ids).toEqual(["4500000001"]);
    expect(json.items[0]).toMatchObject({ track: "A", score: 82, posted: "2026-10-26" });
  });
});

describe("misc", () => {
  it("builds the cron expression from the schedule", () => {
    expect(cronFor({ days: ["Mon", "Wed", "Fri"], time_local: "07:00" })).toBe("0 7 * * 1,3,5");
  });
  it("derives stable IDs from URLs", () => {
    expect(idForUrl("https://www.linkedin.com/jobs/view/clinical-ai-lead-at-acme-4483107067?trk=x")).toBe("4483107067");
    expect(idForUrl("https://www.linkedin.com/jobs/view/4483107067/")).toBe("4483107067");
    expect(idForUrl("https://jobs.lever.co/acme/abc")).toMatch(/^ext-/);
    expect(idForUrl("https://jobs.lever.co/acme/abc?src=1")).toBe(idForUrl("https://jobs.lever.co/acme/abc"));
  });
});

describe("merging roles across territories", () => {
  const w = planWindow({ ...config(), last_run_date: "2026-11-04" }, "2026-11-06");
  const amgen = (id: string, title: string, location: string) => card({ job_id: id, title, company: "Amgen", location, posted: "2026-11-06", url: `https://www.linkedin.com/jobs/view/${id}` });

  it("strips territories but keeps the therapy area", () => {
    expect(baseTitle("Medical Science Liaison - Bone Health - NY")).toBe("Medical Science Liaison - Bone Health");
    expect(baseTitle("Senior Medical Science Liaison - Bone Health - Eastern MA, RI")).toBe("Senior Medical Science Liaison - Bone Health");
    expect(baseTitle("Senior Medical Science Liaison - Bone Health - Austin/San Antonio, TX")).toBe("Senior Medical Science Liaison - Bone Health");
    expect(baseTitle("Medical Science Liaison-Obesity and Related Conditions-San Jose, CA")).toBe("Medical Science Liaison-Obesity and Related Conditions");
    expect(baseTitle("Medical Science Liaison - Southeast Region (FL, GA, PR)")).toBe("Medical Science Liaison");
    expect(baseTitle("Director, Field Medical Affairs, West Coast")).toBe("Director, Field Medical Affairs");
    expect(baseTitle("Field Medical Director, Neuroscience (West)")).toBe("Field Medical Director, Neuroscience");
    expect(baseTitle("Medical Director - Central Nervous System")).toBe("Medical Director - Central Nervous System");
    expect(baseTitle("Sr Director, Translational Research Scientist - MD/PhD")).toBe("Sr Director, Translational Research Scientist - MD/PhD");
  });
  it("makes one row for a batch, keeping every ID and link", () => {
    const { fresh } = normalize(
      [
        amgen("1", "Medical Science Liaison - Bone Health - NY", "Albany, NY"),
        amgen("2", "Senior Medical Science Liaison - Bone Health - Eastern MA, RI", "Boston, MA"),
        amgen("3", "Medical Science Liaison - Bone Health - NJ", "Newark, NJ"),
        amgen("4", "Medical Science Liaison - Obesity - NY", "Albany, NY"),
      ],
      [],
      w,
    );
    expect(fresh).toHaveLength(2);
    expect(fresh[0]).toMatchObject({ title: "Medical Science Liaison - Bone Health (also Senior)", also_listed_in: ["Boston, MA", "Newark, NJ"] });
    expect(allJobIds(fresh[0]!)).toEqual(["1", "2", "3"]);
    expect(fresh[1]!.title).toBe("Medical Science Liaison - Obesity - NY");
  });
  it("scores a merged role on its best location", () => {
    const merged = card({ location: "Austin, TX", also_listed_in: ["Newark, NJ"] });
    expect(scoreJob(merged, judgement(), config(), "2026-10-27", false).breakdown.location_logistics).toBe(10);
  });
});

describe("no silent cuts", () => {
  const cfg = config();
  const w = planWindow({ ...cfg, last_run_date: "2026-10-24" }, "2026-10-27");
  const shown = scoreJob(card({ merged_jobs: [{ job_id: "4500000002", url: "https://www.linkedin.com/jobs/view/4500000002", location: "Boston, MA" }] }), judgement(), cfg, "2026-10-27", false);
  const cut = scoreJob(card({ job_id: "4500000009", title: "Cut Role" }), judgement({ job_id: "4500000009", track_fit: 10 }), cfg, "2026-10-27", false);
  const input = {
    window: w, source: "LinkedIn via browser", retrieved: 2, new_after_dedup: 2, excluded: emptyCounts(), not_retrieved: [], items: [shown], unscored: 0, all_scored: [shown, cut],
    coverage: [{ query: "q1", loaded: 70, estimate: "4,000+", reached_end: false }, { query: "q2", loaded: 12, estimate: "12", reached_end: true }],
  };

  it("counts cut jobs and links the full list", () => {
    expect(renderReport(input, cfg)).toContain("Scored 2 · Shown 1 · Not shown 1 (all scored jobs: [2026-10-27-all.md](2026-10-27-all.md))");
  });
  it("lists every scored job, marking which were shown", () => {
    const all = renderFullList(input);
    expect(all).toMatch(/\| yes \| \[Clinical AI Specialist\]/);
    expect(all).toMatch(/\| no \| \[Cut Role\]/);
  });
  it("links merged listings and records all their IDs as shown", () => {
    const md = renderReport(input, cfg);
    expect(md).toContain("(also: [Boston, MA](https://www.linkedin.com/jobs/view/4500000002))");
    expect(machineReadable(input).new_job_ids).toEqual(["4500000001", "4500000002"]);
  });
  it("flags searches that stopped before the end", () => {
    const md = renderReport(input, cfg);
    expect(md).toContain("Coverage: 1 of 2 searches stopped before the end");
    expect(md).toContain("| q1 | 70 | 4,000+ | **no** |");
    expect(md).toContain("| q2 | 12 | 12 | yes |");
  });
});

describe("merging by the posting's own city", () => {
  it("treats a state-less city in the title as a territory", () => {
    expect(baseTitle("MSL-Obesity and Related Conditions-West Los Angeles", "Los Angeles, CA")).toBe("MSL-Obesity and Related Conditions");
    expect(baseTitle("Medical Director - Immunology", "Boston, MA")).toBe("Medical Director - Immunology");
  });
});

describe("uncapped report", () => {
  it("max_report_items 0 shows every scored job, stretch and Track D included", () => {
    const cfg = { ...config(), search: { ...config().search, max_report_items: 0 } };
    const low = Array.from({ length: 8 }, (_, i) => scoreJob(card({ job_id: `s${i}` }), judgement({ job_id: `s${i}`, track_fit: 0, qualification_match: 0 }), cfg, "2026-10-27", false));
    const d = scoreJob(card({ job_id: "d" }), judgement({ job_id: "d", track: "D", track_fit: 0, qualification_match: 0 }), cfg, "2026-10-27", false);
    expect(selectForReport([...low, d], cfg)).toHaveLength(9);
  });
});
