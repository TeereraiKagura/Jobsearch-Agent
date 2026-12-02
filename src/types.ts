export type TrackId = "A" | "B" | "C" | "D" | "E" | "F";

export interface Track {
  id: TrackId;
  name: string;
  priority: number;
  queries: string[];
}

export interface SearchConfig {
  version: string;
  candidate: string;
  last_run_date?: string;
  schedule: { days: string[]; time_local: string; timezone: string };
  search: {
    url_template: string;
    /** LinkedIn locations, each searched separately (default: United States). */
    locations?: string[];
    canonical_job_url: string;
    recency_codes: Record<string, string>;
    default_window_days: number;
    max_window_days: number;
    /** Most jobs in the report; 0 shows every scored job with no stretch limits. */
    max_report_items: number;
    authwall_retries: number;
    /** Most full postings opened per run (default 40). */
    max_deep_reads?: number;
    /** Most "load more" rounds per search (default 8). */
    max_scroll_rounds?: number;
    /** Oldest career-site posting to report, in days (default 60). */
    max_career_age_days?: number;
  };
  tracks: Track[];
  exclusions: {
    title_patterns: string[];
    device_field_specialist_patterns: string[];
    non_us: boolean;
    never_exclude_for: string[];
  };
  scoring: {
    weights: Record<string, number>;
    tiers: { top_pick: number; strong: number; worth_a_look: number };
    deep_read_threshold: number;
    preferred_locations_full_score: string[];
    hub_locations: string[];
    known_gaps: string[];
    differentiators: Record<string, number>;
    /** Employer-signal 5 list for rule-based scoring; defaults to the brief's applied-to companies. */
    preferred_employers?: string[];
  };
  seen_job_ids: string[];
  career_sites?: CareerSite[];
}

/** A company checked directly. "linkedin" means its own site refuses automated access. */
export interface CareerSite {
  name: string;
  type: "smartrecruiters" | "greenhouse" | "workday" | "lundbeck" | "sitemap" | "ukg" | "page" | "linkedin";
  /** Company or tenant ID on the platform. */
  id?: string;
  /** Page, feed or sitemap URL (for Workday, the host). */
  url?: string;
  board?: string;
  facets?: Record<string, string[]>;
  /** Search terms, or for a sitemap, words the job's URL must contain. */
  terms?: string[];
  /** Extra LinkedIn search for this company. */
  linkedin_query?: string;
  /** Works only in CNS, so its MSL roles count as CNS even when the title doesn't say so. */
  cns?: boolean;
}

export interface CareerSiteStatus {
  name: string;
  /** Openings read, or null if the site couldn't be read. */
  found: number | null;
  note?: string;
}

/** One result card as read from a search page, before any judgement. */
export interface JobCard {
  job_id: string;
  title: string;
  company: string;
  location: string;
  /** Raw posted-age text, e.g. "2 days ago". */
  age_text: string;
  /** ISO date (YYYY-MM-DD) when the page exposed one or it could be derived. */
  posted: string | null;
  early_applicant: boolean;
  url: string;
  query: string;
  also_listed_in: string[];
  /** Set for jobs read from a company career site, which aren't limited to the recency window. */
  source?: "career";
  /** The URL is a shared listing page, so there is no posting to open. */
  no_detail?: boolean;
  /** Other listings of this role (other territories or levels) merged into this row. */
  merged_jobs?: { job_id: string; url: string; location: string }[];
}

/** How much of one search's results was actually loaded. */
export interface QueryCoverage {
  query: string;
  loaded: number;
  /** LinkedIn's own result estimate, e.g. "4,000+"; null if the page didn't show one. */
  estimate: string | null;
  reached_end: boolean;
}

export type ExclusionCategory = "engineering" | "device_sales" | "finance" | "academic" | "other";

export interface Window {
  run_date: string;
  since: string;
  days: number;
  recency_code: string;
}

export interface Differentiators {
  psychiatry_neurology: boolean;
  clinical_ai_digital_evaluation: boolean;
  vc_diligence_fundraising: boolean;
  device_biotech_commercialization: boolean;
  global_public_health: boolean;
}

/** The parts of the rubric that need judgement; Claude supplies these. */
export interface Judgement {
  job_id: string;
  track: TrackId | null;
  exclude: "engineering" | "device_sales" | "finance" | "academic" | "non_us" | "off_target" | null;
  track_fit: number;
  qualification_match: number;
  differentiators: Differentiators;
  employer_signal: number;
  /** Hard requirement she can't meet (e.g. active US medical licence); forces Stretch tier. */
  hard_requirement_gap: string | null;
  remote: boolean | null;
  why: string;
  gap: string;
}

export type Tier = "top_pick" | "strong" | "worth_a_look" | "stretch";

export interface ScoreBreakdown {
  track_fit: number;
  qualification_match: number;
  differentiator_leverage: number;
  seniority_realism: number;
  location_logistics: number;
  freshness_competition: number;
  employer_signal: number;
}

export interface ScoredJob {
  card: JobCard;
  track: TrackId;
  score: number;
  breakdown: ScoreBreakdown;
  tier: Tier;
  why: string;
  gap: string;
  deep_read: boolean;
}

export interface RetrievalResult {
  cards: JobCard[];
  not_retrieved: string[];
  source: "LinkedIn via browser" | "web search fallback";
}
