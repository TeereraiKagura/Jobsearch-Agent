import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { gapMatcher, parseAppliedCompanies, RuleJudge, titlePatterns, tokenize } from "../src/score/heuristics.js";
import { card, config } from "./helpers.js";

const brief = fs.readFileSync(new URL("../examples/candidate-brief.example.md", import.meta.url), "utf8");
const judge = new RuleJudge(config(), brief);
const judgeOne = (over: Parameters<typeof card>[0], description?: string) => judge.judgeOne(card(over), description);

describe("brief parsing", () => {
  it("tokenizes with synonyms and plural stemming", () => {
    expect(tokenize("Life Sciences VC Ventures")).toEqual(["lifescience", "venture", "venture"]);
  });
  it("expands parentheses and spaced-slash variants, and drops generic-only titles", () => {
    expect(titlePatterns("Medical Director (AI / digital)")).toEqual([[[["medical"]], [["director"]], [["ai"], ["digital"]]]]);
    expect(titlePatterns("Technology Transfer / Technology Licensing")).toHaveLength(2);
    expect(titlePatterns("Senior Associate")).toEqual([]);
    expect(titlePatterns("Principal (stretch)")).toEqual([]);
  });
  it("reads applied-to companies", () => {
    expect(parseAppliedCompanies(brief)).toEqual(["Example Neuro Therapeutics", "Example Health AI"]);
  });
});

describe("track fit", () => {
  it("core brief title → 25", () => {
    expect(judgeOne({ title: "Senior Clinical Product Manager" })).toMatchObject({ track: "A", track_fit: 25 });
    expect(judgeOne({ title: "Healthcare VC Associate" })).toMatchObject({ track: "B", track_fit: 25 });
    expect(judgeOne({ title: "Technology Licensing Manager" })).toMatchObject({ track: "C", track_fit: 25 });
  });
  it("quoted query phrase → 18", () => {
    expect(judgeOne({ title: "Director, Clinical AI Research & Evaluation" })).toMatchObject({ track: "A", track_fit: 18 });
  });
  it("Track D is capped at 10 outside CNS MSL", () => {
    expect(judgeOne({ title: "Medical Science Liaison, Oncology" })).toMatchObject({ track: "D", track_fit: 10 });
  });
  it("off-target and implicit engineering titles are excluded", () => {
    expect(judgeOne({ title: "Clinical Research Coordinator" }).exclude).toBe("off_target");
    expect(judgeOne({ title: "AI Engineer, Healthcare AI" }).exclude).toBe("engineering");
    expect(judgeOne({ title: "Clinical Prompt Engineer" }).exclude).toBeNull();
    expect(judgeOne({ title: "Senior Data Scientist - AI Engineering - Clinical Applications" }).exclude).toBe("engineering");
  });
  it("non-US location is excluded unless remote", () => {
    expect(judgeOne({ location: "London, England, United Kingdom" }).exclude).toBe("non_us");
    const ca = judgeOne({ location: "Toronto, Ontario, Canada" });
    expect(ca.exclude).toBeNull();
    expect(ca.gap).toContain("Canada: check work authorization");
    expect(judgeOne({ location: "Mississauga, ON" }).gap).toContain("Canada");
    expect(judgeOne({ location: "New York, NY" }).gap).not.toContain("Canada");
    expect(judgeOne({ location: "Shanghai, NC" }).exclude).toBe("non_us");
  });
  it("keeps query qualifiers: a Medical Director needs AI/digital to count as Track A", () => {
    expect(judgeOne({ title: "U.S. Medical Director - Immunology" }).exclude).toBe("off_target");
    expect(judgeOne({ title: "Medical Director, Digital Health AI" })).toMatchObject({ track: "A", track_fit: 25 });
    expect(judgeOne({ title: "Psychiatric Mental Health Nurse Practitioner" }).track).not.toBe("A");
  });
  it("one-word target titles don't count as core", () => {
    expect(judgeOne({ title: "Professor (all ranks) in AI/ML in Translational Women's Health" }).exclude).toBe("academic");
    expect(judgeOne({ title: "Senior Director, Discovery & Translational Development" }).track_fit).toBeLessThan(25);
  });
  it("excludes banking roles and non-health postings once read", () => {
    expect(judgeOne({ title: "Managing Director - Life Sciences Venture Banking" }).exclude).toBe("finance");
    expect(judgeOne({ title: "Technology Licensing Manager", company: "Funko" }, "Manage licensing deals for toys and collectibles.").exclude).toBe("off_target");
  });
  it("doesn't flag VC or commercialization from generic pharma words", () => {
    const d = judgeOne({}, "Our portfolio of products will launch soon. We partner with investors across biotech.").differentiators;
    expect(d.vc_diligence_fundraising).toBe(false);
    expect(d.device_biotech_commercialization).toBe(false);
  });
});

describe("posting text rules", () => {
  const desc = [
    "We are hiring a physician to evaluate clinical AI tools for mental health.",
    "Experience with FHIR or HL7 is required.",
    "Familiarity with LLMs is a plus.",
    "This role is fully remote.",
  ].join("\n");

  it("scores gaps by required vs preferred and credits MD requests", () => {
    const j = judgeOne({}, desc);
    // 25 - 10 (FHIR required) - 5 (LLM preferred) + 5 (physician) = 15
    expect(j.qualification_match).toBe(15);
    expect(j.gap).toBe("hands-on LLM/generative AI evaluation (preferred); EHR/HL7/FHIR (required)");
    expect(j.why).toContain("MD/physician requested");
  });
  it("flags differentiators and remote status", () => {
    const j = judgeOne({}, desc);
    expect(j.differentiators).toMatchObject({ psychiatry_neurology: true, clinical_ai_digital_evaluation: true, vc_diligence_fundraising: false });
    expect(j.remote).toBe(true);
  });
  it("hard licence requirement → stretch flag", () => {
    expect(judgeOne({}, "An active unrestricted medical license is required.").hard_requirement_gap).toBe("requires an active US medical licence");
    expect(judgeOne({}, "Board certification preferred.").hard_requirement_gap).toBeNull();
  });
  it("says when the posting wasn't read", () => {
    expect(judgeOne({}).gap).toBe("not checked (title only)");
    expect(judgeOne({}, "Join our team.").gap).toBe("none found in posting");
  });
  it("doesn't read a state abbreviation as an MD request", () => {
    expect(judgeOne({}, "Office in Baltimore, MD.").why).not.toContain("MD/physician");
  });
  it("maps gap labels to posting patterns", () => {
    expect(gapMatcher("GI").test("GI experience")).toBe(true);
    expect(gapMatcher("GI").test("a gi joe")).toBe(false);
    expect(gapMatcher("US medical licence").test("licensing manager")).toBe(false);
    expect(gapMatcher("rare disease").test("Rare Disease MSL")).toBe(true);
  });
});

describe("employer signal", () => {
  it("applied-to companies 5, recruiters 1, others 3", () => {
    expect(judgeOne({ company: "Example Health AI" }).employer_signal).toBe(5);
    expect(judgeOne({ company: "BioSpace" }).employer_signal).toBe(1);
    expect(judgeOne({ company: "Acme Health" }).employer_signal).toBe(3);
  });
});

describe("Track E: health tech and tech sales", () => {
  const salesQuery = config().tracks.find((t) => t.id === "E")!.queries[2]!;
  it("core sales titles from the brief → 25", () => {
    expect(judgeOne({ title: "Enterprise Account Executive, Health Systems" })).toMatchObject({ track: "E", track_fit: 25 });
    expect(judgeOne({ title: "Account Executive, SaaS" })).toMatchObject({ track: "E", track_fit: 25 });
    expect(judgeOne({ title: "Sales Development Representative" })).toMatchObject({ track: "E", track_fit: 25 });
  });
  it("a plain sales title found by a Track E search is adjacent (10)", () => {
    expect(judgeOne({ title: "Account Executive, Mid-Market", query: salesQuery })).toMatchObject({ track: "E", track_fit: 10 });
    expect(judgeOne({ title: "Account Executive, Mid-Market" }).exclude).toBe("off_target");
  });
  it("tech sales passes without health words once read; non-tech sales doesn't", () => {
    expect(judgeOne({ title: "Account Executive, Mid-Market", query: salesQuery }, "Sell our cloud software platform to mid-market teams.").exclude).toBeNull();
    expect(judgeOne({ title: "Account Executive, Mid-Market", query: salesQuery }, "Sell commercial insurance policies to restaurants.").exclude).toBe("off_target");
  });
  it("device field sales stays excluded", () => {
    expect(judgeOne({ title: "Territory Manager - Surgical Sales", query: salesQuery }).exclude).toBe("device_sales");
  });
});
