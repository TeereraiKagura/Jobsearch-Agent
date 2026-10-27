import { describe, expect, it } from "vitest";
import { normalize } from "../src/normalize.js";
import { selectForReport } from "../src/rank.js";
import { renderReport } from "../src/report.js";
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
