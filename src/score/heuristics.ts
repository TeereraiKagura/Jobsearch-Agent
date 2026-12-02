import type { Differentiators, JobCard, Judgement, SearchConfig, TrackId } from "../types.js";

/**
 * Free, rule-based replacement for the Claude judgement pass. Everything it knows
 * comes from data the project already has:
 *   - target titles: the bullet lists under "### Track X" in the candidate brief
 *   - track phrases: the quoted phrases in each track's search queries
 *   - gaps: config.scoring.known_gaps
 *   - preferred employers: the brief's "applications already submitted" companies
 * Track fit and exclusions read the title only; gaps, differentiators and remote
 * status also read the full posting once it has been deep-read.
 */

// ---------- tokens and title patterns ----------

const SYNONYMS: [RegExp, string][] = [
  [/\bartificial intelligence\b/gi, "ai"],
  [/\blife sciences?\b/gi, "lifescience"],
  [/\bventure capital\b/gi, "venture"],
  [/\bvc\b/gi, "venture"],
  [/\bmsl\b/gi, "medical science liaison"],
  [/\bsr\.?\b/gi, "senior"],
  [/&/g, " and "],
];

const STOP = new Set(["a", "an", "and", "or", "of", "the", "in", "for", "to", "with", "at", "on", "e", "g", "eg", "role", "roles", "program", "programs", "context", "contexts", "often", "etc", "senior", "junior", "jr"]);
/** Words too common in titles to signal a track on their own. */
const GENERIC = new Set([...STOP, "lead", "head", "principal", "staff", "chief", "vp", "vice", "president", "executive", "director", "manager", "associate", "assistant", "specialist", "analyst", "i", "ii", "iii", "iv", "new", "us", "remote", "strategy", "scientist", "development", "health"]);

const stem = (w: string) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);

const applySynonyms = (text: string) => SYNONYMS.reduce((t, [re, rep]) => t.replace(re, rep), text);

export function tokenize(text: string): string[] {
  return applySynonyms(text).toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter(Boolean).map(stem);
}

/** A title pattern: every group must be satisfied; a group is satisfied by any one of its alternatives (each a token list). */
type Pattern = string[][][];

const satisfies = (tokens: Set<string>, p: Pattern) =>
  p.length > 0 && p.every((group) => group.some((alt) => alt.length > 0 && alt.every((t) => tokens.has(t))));

const wordsPattern = (text: string): Pattern => tokenize(text).filter((t) => !STOP.has(t)).map((t) => [[t]]);

const DOMAIN_ACRONYMS = new Set(["AI", "CNS", "ML"]);

/** Word-level pattern; slash-joined words are alternatives ("Safety / Validation / Quality"). */
function basePattern(base: string): Pattern {
  const pattern: Pattern = [];
  const words = base.split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    if (words[i] === "/") continue;
    const alts = [words[i]!];
    while (words[i + 1] === "/" && words[i + 2]) {
      alts.push(words[i + 2]!);
      i += 2;
    }
    const group = alts.map((a) => tokenize(a).filter((t) => !STOP.has(t))).filter((a) => a.length);
    if (group.length) pattern.push(group);
  }
  return pattern;
}

/**
 * A brief title → one pattern per variant. "Medical Director (AI / digital)" adds a
 * group from the parentheses; "Technology Transfer / Technology Licensing" (multi-word
 * on every side of the slash) is two whole-title variants. Variants made only of
 * generic words ("Senior Associate", "Principal") are dropped: too broad to mean a track.
 */
export function titlePatterns(title: string): Pattern[] {
  const parens = [...title.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]!.trim());
  const base = applySynonyms(title.replace(/\([^)]*\)/g, " "));
  // Only a spaced " / " can separate whole titles; "health/medical" is a word-level choice.
  const segments = base.split(/\s+\/\s+/).map((s) => s.trim()).filter(Boolean);
  const variants = (segments.length > 1 && segments.every((s) => s.split(/\s+/).length >= 2) ? segments : [base]).map((v) => v.replace(/\//g, " / "));

  const extra: Pattern = [];
  for (const p of parens) {
    // Skip asides ("stretch", "e.g. …") and bare acronyms ("EIR", "BD") unless they're domain terms.
    if (/stretch|e\.g|often|added|lower|priority/i.test(p) || (/^[A-Z]{2,5}$/.test(p) && !DOMAIN_ACRONYMS.has(p))) continue;
    const group = p.split(/[/,]/).map((a) => tokenize(a).filter((t) => !STOP.has(t))).filter((a) => a.length);
    if (group.length) extra.push(group);
  }
  // A target title needs two or more concepts; one word ("Translational") is too broad to mean a track.
  return variants
    .map((v) => [...basePattern(v), ...extra])
    .filter((p) => p.length >= 2 && p.some((group) => group.some((alt) => alt.some((t) => !GENERIC.has(t)))));
}

/** Target titles per track from the brief's "### Track X" bullet lists. */
export function parseBriefTracks(brief: string): Map<TrackId, Pattern[]> {
  const out = new Map<TrackId, Pattern[]>();
  let track: TrackId | null = null;
  for (const line of brief.split(/\r?\n/)) {
    const heading = line.match(/^#{1,4}\s+(.*)/);
    if (heading) {
      const m = heading[1]!.match(/^Track\s+([A-F])\b/);
      track = m ? (m[1] as TrackId) : null;
      continue;
    }
    const bullet = line.match(/^\s*[-*]\s+(.*)/);
    if (!track || !bullet) continue;
    let text = bullet[1]!.replace(/\*\*/g, "");
    const quoted = [...text.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
    text = text.replace(/e\.g\.?[^·]*/gi, " ").replace(/"[^"]*"/g, " ");
    const titles = [...text.split(/[·:]|,(?![^(]*\))/), ...quoted].map((s) => s.trim()).filter((s) => s.length > 2);
    const list = out.get(track) ?? [];
    for (const t of titles) list.push(...titlePatterns(t));
    out.set(track, list);
  }
  return out;
}

/** Companies the candidate already applied to, from the brief (used as an employer-fit signal). */
export function parseAppliedCompanies(brief: string): string[] {
  const line = brief.split(/\r?\n/).find((l) => /applications already submitted/i.test(l));
  if (!line) return [];
  const list = line.includes("):") ? line.slice(line.indexOf("):") + 2) : line.slice(line.indexOf(":") + 1);
  return list
    .split(",")
    .map((s) => s.replace(/\([^)]*\)/g, "").replace(/\.$/, "").trim())
    .filter((s) => s && !/^plus\b|~/i.test(s));
}

// ---------- posting-text rules ----------

const LICENCE_RE = /\b(medical licen[cs]e|licensed (physician|to practice)|board[- ]certifi\w*|unrestricted (medical )?licen[cs]e|state medical licen[cs]e|residency training)\b/i;

/** Map a known_gaps label to what it looks like in a posting. Unknown labels match their own words. */
const GAP_RULES: [RegExp, RegExp][] = [
  [/llm|generative/i, /\b(LLMs?|large language models?|generative AI|gen ?AI|RLHF|prompt engineering|eval(uation)? harness(es)?)\b/i],
  [/ehr|fhir|hl7/i, /\b(EHRs?|EMRs?|HL7|FHIR|Epic|Cerner|interoperability)\b/i],
  [/product management/i, /\b(product management experience|years of product management|experience as a product manager|product manager experience|roadmap ownership|own(ing)? (the|a) (product )?roadmap)\b/i],
  [/coding|software/i, /\b(Python|PyTorch|TensorFlow|production code|production[- ]grade code|software engineering experience)\b/i],
  [/licen[cs]e/i, LICENCE_RE],
  [/dermatolog/i, /\bdermatolog\w*/i],
  [/^gi$/i, /\b(GI|[Gg]astroenterolog\w*|[Hh]epatolog\w*)\b/],
  [/oncolog|hematolog/i, /\b(oncolog\w*|hematolog\w*|haematolog\w*)\b/i],
  [/transplant/i, /\btransplant\w*/i],
  [/functional|longevity/i, /\b(functional medicine|longevity|healthspan)\b/i],
];

/** CNS in a job title. Excludes neuro-oncology and neuroendocrine, which are oncology. */
const CNS_TITLE = /\b(psychiatr\w*|neuro(?!-?onc|-?endocrine)\w*|CNS|mental health|depress\w*|MDD|TRD|schizophreni\w*|bipolar|alzheimer\w*|dementia|parkinson\w*|movement disorders?|epilep\w*|migraine|narcolepsy|sleep|insomnia|ADHD|tardive|multiple sclerosis|ALS|gMG|NMOSD)\b/i;
const MSL_TITLE = /\b(medical science liaisons?|MSLs?)\b/i;

/** Canadian locations are in scope, but work authorization there isn't covered by the brief. */
const CANADA = /\b(canada|toronto|ontario|vancouver|montr[eé]al|calgary|ottawa|edmonton|winnipeg|mississauga|quebec|british columbia|alberta)\b|,\s*(ON|BC|QC|AB|MB|SK|NS|NB|NL|PE)\b/i;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function gapMatcher(label: string): RegExp {
  const rule = GAP_RULES.find(([l]) => l.test(label.trim()));
  if (rule) return rule[1];
  const terms = label.split(/[/,]/).map((t) => t.trim()).filter(Boolean).map(escape);
  return new RegExp(`\\b(${terms.join("|")})\\b`, "i");
}

const DIFFERENTIATOR_RULES: Record<keyof Differentiators, RegExp> = {
  psychiatry_neurology: /\b(psychiatr\w*|neurolog\w*|neuroscien\w*|neuro|CNS|mental health|behavioral health|depress\w*|schizophreni\w*|bipolar|alzheimer\w*|parkinson\w*|epilep\w*|migraine)\b/i,
  clinical_ai_digital_evaluation: /\b((clinical|medical|healthcare|health) AI|AI (evaluation|safety|validation|quality)|clinical (AI|validation)|model evaluation|digital health|digital therapeutic\w*|evaluat\w* (of )?(AI|digital))\b/i,
  // Specific terms only: "investors", "portfolio", "launch" and "biotech" appear in nearly every pharma posting.
  vc_diligence_fundraising: /\b(venture capital|VC|venture (fund|studio|investing|investment)s?|due diligence|scientific diligence|clinical diligence|fundrais\w*|investor relations|EIR|entrepreneur in residence|origination|deal flow|startup diligence)\b/i,
  device_biotech_commercialization: /\b(commerciali[sz]ation|commerciali[sz]e|medical devices?|medtech|go-to-market|market access|technology transfer|tech transfer)\b/i,
  global_public_health: /\b(public health|global health|epidemiolog\w*|population health|health equity|LMICs?)\b/i,
};

const DIFFERENTIATOR_LABELS: Record<keyof Differentiators, string> = {
  psychiatry_neurology: "psychiatry/neurology",
  clinical_ai_digital_evaluation: "clinical AI/digital evaluation",
  vc_diligence_fundraising: "VC/diligence",
  device_biotech_commercialization: "commercialization",
  global_public_health: "public health",
};

// Brief exclusions the config's exact title patterns don't catch.
const IMPLICIT_ENGINEERING = /\b(engineer\w*|developer|programmer|devops|architect|data scientist|applied scientist|machine learning|ML)\b/i;
/** Engineering even when the title shares words with a target ("Data Scientist - AI Engineering - Clinical" vs "Clinical Scientist (AI)"). */
const ALWAYS_ENGINEERING = /\b(data scientist|applied scientist|machine learning|ML|software|AI engineering|data engineer\w*)\b/i;
const IMPLICIT_ACADEMIC = /\b(professor|faculty|postdoc\w*|lecturer|tenure[- ]track)\b/i;
const IMPLICIT_FINANCE = /\b(banking|banker|equity research|hedge fund|wealth management|trader)\b/i;
const NON_US = /\b(united kingdom|england|london|ireland|india|germany|france|netherlands|switzerland|singapore|australia|mexico|brazil|china|shanghai|beijing|japan|tokyo|korea|seoul)\b/i;
/** A deep-read posting with none of these words isn't a health role ("Licensing Manager" at a toy company). */
const HEALTH_CONTEXT = /\b(health\w*|medic\w*|clinic\w*|biotech\w*|pharma\w*|lifescience|life sciences?|therapeut\w*|patients?|biolog\w*|hospital\w*|neuro\w*|psychiatr\w*|diseases?|drugs?|diagnos\w*)\b/i;
/** The sales track also takes general tech sales, so a tech context is enough there. */
const TECH_CONTEXT = /\b(saas|software|platform|cloud|AI|artificial intelligence|machine learning|data|analytics|tech\w*|digital)\b/i;
/** Generic sales titles ("Account Executive", "Account Executive, Mid-Market") that carry no track words. */
const SALES_TITLE = /\b(account executive|account manager|sales|business development representative|solutions? consultant|customer success)\b/i;
/** Brief exclusion: device field sales / OR case support, even when found by a sales search. */
const DEVICE_SALES_TITLE = /\b(surgical|orthopa?edic|spine|implant\w*|capital equipment|case coverage|operating room|territory manager)\b/i;
const RECRUITER = /\b(staffing|recruit\w*|talent|search partners|biospace|jobs|careers|headhunt\w*)\b/i;
// "MD" not after a comma, so "Baltimore, MD" doesn't count.
const MD_RE = /(?<!,\s?)\b(M\.D\.|MD|MD\/DO|DO\/MD|[Pp]hysicians?|medical degree|[Dd]octor of [Mm]edicine)\b/;
const REQUIRED_RE = /\b(required|requires?|must|minimum|mandatory|need to have)\b/i;
const PREFERRED_RE = /\b(preferred|a plus|nice to have|bonus|ideally|desired)\b/i;

const sentences = (text: string) => text.split(/(?<=[.!?])\s+|\n+|•|;/).map((s) => s.trim()).filter(Boolean);

// ---------- the judge ----------

interface TrackMatch {
  track: TrackId;
  fit: number;
  reason: string;
  core: boolean;
}

export class RuleJudge {
  private core: Map<TrackId, Pattern[]>;
  private phrases = new Map<TrackId, { text: string; pattern: Pattern }[]>();
  private distinct = new Map<TrackId, Set<string>>();
  private queryTrack = new Map<string, TrackId>();
  private gaps: { label: string; re: RegExp }[];
  private preferredEmployers: string[];
  /** The track whose name says "sales" (Track E), if configured. */
  private salesTrack: TrackId | undefined;
  private cnsCompanies: string[];

  constructor(private config: SearchConfig, brief: string) {
    this.core = parseBriefTracks(brief);
    for (const t of config.tracks) {
      // Each OR-separated query segment, qualifiers included: `"Medical Director" AI` means
      // medical + director + AI, not any Medical Director. Generic-only segments ("lead") are dropped.
      const segments = t.queries.flatMap((q) => q.split(/\s+OR\s+/)).map((s) => s.replace(/"/g, "").trim());
      this.phrases.set(
        t.id,
        segments
          .map((text) => ({ text, pattern: wordsPattern(text) }))
          .filter((x) => x.pattern.some((g) => g.some((alt) => alt.some((tok) => !GENERIC.has(tok))))),
      );
      const tokens = new Set<string>();
      for (const p of [...(this.core.get(t.id) ?? []), ...this.phrases.get(t.id)!.map((x) => x.pattern)])
        for (const group of p) for (const alt of group) for (const tok of alt) if (!GENERIC.has(tok)) tokens.add(tok);
      this.distinct.set(t.id, tokens);
      for (const q of t.queries) this.queryTrack.set(q, t.id);
    }
    this.cnsCompanies = (config.career_sites ?? []).filter((s) => s.cns).map((s) => s.name.toLowerCase());
    this.salesTrack = config.tracks.find((t) => /\bsales\b/i.test(t.name))?.id;
    this.gaps = config.scoring.known_gaps.map((label) => ({ label, re: gapMatcher(label) }));
    this.preferredEmployers = (config.scoring.preferred_employers ?? parseAppliedCompanies(brief)).map((c) => c.toLowerCase());
  }

  /** Best track for a title. Ties go to the track whose query found it, then to track priority. */
  matchTrack(card: JobCard): TrackMatch | null {
    const tokens = new Set(tokenize(card.title));
    const matches: TrackMatch[] = [];
    for (const t of this.config.tracks) {
      const isD = t.id === "D";
      const core = (this.core.get(t.id) ?? []).some((p) => satisfies(tokens, p));
      const phrase = this.phrases.get(t.id)!.find((x) => satisfies(tokens, x.pattern));
      const hits = [...this.distinct.get(t.id)!].filter((tok) => tokens.has(tok)).length;
      if (core) matches.push({ track: t.id, fit: isD ? 10 : 25, reason: `core ${t.name} title`, core: true });
      else if (phrase) matches.push({ track: t.id, fit: isD ? 10 : 18, reason: `matches "${phrase.text}"`, core: false });
      else if (hits >= 2) matches.push({ track: t.id, fit: 10, reason: `related to ${t.name}`, core: false });
    }
    const own = this.queryTrack.get(card.query);
    // A plain sales title found by a sales-track search is adjacent; the search itself was qualified (SaaS, AI, healthcare).
    if (own && own === this.salesTrack && SALES_TITLE.test(card.title) && !matches.some((m) => m.track === own)) {
      const name = this.config.tracks.find((t) => t.id === own)!.name;
      matches.push({ track: own, fit: 10, reason: `sales role found by a ${name} search`, core: false });
    }
    // CNS MSL roles are a priority again, so they get full track fit instead of Track D's cap.
    const cnsCompany = this.cnsCompanies.some((c) => card.company.toLowerCase().startsWith(c));
    if (MSL_TITLE.test(card.title) && (CNS_TITLE.test(card.title) || cnsCompany) && this.config.tracks.some((t) => t.id === "D")) {
      matches.push({ track: "D", fit: 25, reason: CNS_TITLE.test(card.title) ? "core CNS MSL title" : "MSL role at a CNS company", core: true });
    }
    if (!matches.length) return null;
    const prio = (id: TrackId) => this.config.tracks.find((t) => t.id === id)?.priority ?? 99;
    matches.sort((a, b) => b.fit - a.fit || Number(b.track === own) - Number(a.track === own) || prio(a.track) - prio(b.track));
    return matches[0]!;
  }

  judgeOne(card: JobCard, description?: string): Judgement {
    const match = this.matchTrack(card);
    const text = `${card.title}\n${description ?? ""}`;
    const remote = /\bremote\b/i.test(card.location) || /\b(fully remote|remote[- ]first|100% remote|remote \(US\)|remote within the (US|United States)|work from home)\b/i.test(description ?? "")
      ? true
      : /\b(hybrid|on-?site|in[- ]office)\b/i.test(description ?? "")
        ? false
        : null;

    const base: Judgement = {
      job_id: card.job_id,
      track: match?.track ?? null,
      exclude: null,
      track_fit: match?.fit ?? 0,
      qualification_match: 25,
      differentiators: {
        psychiatry_neurology: false,
        clinical_ai_digital_evaluation: false,
        vc_diligence_fundraising: false,
        device_biotech_commercialization: false,
        global_public_health: false,
      },
      employer_signal: 3,
      hard_requirement_gap: null,
      remote,
      why: "",
      gap: "none",
    };

    if (IMPLICIT_ACADEMIC.test(card.title)) return { ...base, exclude: "academic" };
    if (IMPLICIT_FINANCE.test(card.title)) return { ...base, exclude: "finance" };
    if (!match) return { ...base, exclude: "off_target" };
    if (ALWAYS_ENGINEERING.test(card.title) || (!match.core && IMPLICIT_ENGINEERING.test(card.title))) return { ...base, exclude: "engineering" };
    if (NON_US.test(card.location) && remote !== true) return { ...base, exclude: "non_us" };
    const isSales = match.track === this.salesTrack;
    if (isSales && DEVICE_SALES_TITLE.test(card.title)) return { ...base, exclude: "device_sales" };
    // The sales track includes general tech sales, so a tech context is enough there.
    if (description && !HEALTH_CONTEXT.test(text) && !(isSales && TECH_CONTEXT.test(text))) return { ...base, exclude: "off_target" };

    // Qualification match: -10 per required gap, -5 per preferred gap, +5 if an MD is asked for.
    let qual = 25;
    const found: string[] = [];
    for (const { label, re } of this.gaps) {
      if (re.test(card.title)) {
        qual -= 10;
        found.push(`${label} (in title)`);
        continue;
      }
      const s = description ? sentences(description).find((x) => re.test(x)) : undefined;
      if (!s) continue;
      const required = REQUIRED_RE.test(s) && !PREFERRED_RE.test(s);
      qual -= required ? 10 : 5;
      found.push(`${label}${required ? " (required)" : " (preferred)"}`);
    }
    const mdWanted = MD_RE.test(text);
    if (mdWanted) qual += 5;

    let hard: string | null = null;
    if (description) {
      for (const s of sentences(description)) {
        if (!REQUIRED_RE.test(s) || PREFERRED_RE.test(s)) continue;
        if (LICENCE_RE.test(s)) hard = "requires an active US medical licence";
        else if (/\bPharm\.?D\b/.test(s) && !MD_RE.test(s)) hard = "PharmD required";
        else if (/\b(RN|[Rr]egistered [Nn]urse)\b/.test(s) && !MD_RE.test(s)) hard = "RN required";
        if (hard) break;
      }
    }

    const differentiators = Object.fromEntries(
      Object.entries(DIFFERENTIATOR_RULES).map(([k, re]) => [k, re.test(text)]),
    ) as unknown as Differentiators;

    const company = card.company.toLowerCase();
    const employer = this.preferredEmployers.some((e) => e && company.includes(e))
      ? 5
      : RECRUITER.test(card.company) || /\bour client\b/i.test(description ?? "")
        ? 1
        : 3;

    const uses = (Object.keys(differentiators) as (keyof Differentiators)[]).filter((k) => differentiators[k]).map((k) => DIFFERENTIATOR_LABELS[k]);
    const why = [
      match.reason.charAt(0).toUpperCase() + match.reason.slice(1),
      uses.length ? `uses ${uses.join(", ")}` : "",
      mdWanted ? "MD/physician requested" : "",
    ].filter(Boolean).join("; ");
    const gaps = [...found, ...(CANADA.test(card.location) ? ["Canada: check work authorization"] : [])];
    const gap = gaps.length ? gaps.join("; ") : description ? "none found in posting" : "not checked (title only)";

    return {
      ...base,
      qualification_match: Math.min(Math.max(qual, 0), 25),
      differentiators,
      employer_signal: employer,
      hard_requirement_gap: hard,
      why,
      gap,
    };
  }

  async judge(cards: JobCard[], descriptions = new Map<string, string>()): Promise<Map<string, Judgement>> {
    return new Map(cards.map((c) => [c.job_id, this.judgeOne(c, descriptions.get(c.url))]));
  }
}
