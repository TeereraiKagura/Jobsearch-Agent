import fs from "node:fs";
import type { JobCard, Judgement, SearchConfig } from "../src/types.js";

export const config = (): SearchConfig =>
  JSON.parse(fs.readFileSync(new URL("../examples/search-config.example.json", import.meta.url), "utf8"));

export const card = (over: Partial<JobCard> = {}): JobCard => ({
  job_id: "4500000001",
  title: "Clinical AI Specialist",
  company: "Acme Health",
  location: "New York, NY",
  age_text: "1 day ago",
  posted: "2026-10-26",
  early_applicant: false,
  url: "https://www.linkedin.com/jobs/view/4500000001",
  query: "q",
  also_listed_in: [],
  ...over,
});

export const judgement = (over: Partial<Judgement> = {}): Judgement => ({
  job_id: "4500000001",
  track: "A",
  exclude: null,
  track_fit: 25,
  qualification_match: 20,
  differentiators: {
    psychiatry_neurology: false,
    clinical_ai_digital_evaluation: true,
    vc_diligence_fundraising: false,
    device_biotech_commercialization: false,
    global_public_health: false,
  },
  employer_signal: 3,
  hard_requirement_gap: null,
  remote: null,
  why: "Clinical evaluation of AI tools",
  gap: "none",
  ...over,
});
