import type { Rejection } from "./rejections.js";
import type { ExclusionCategory, JobCard, SearchConfig } from "./types.js";

const ENGINEERING = /engineer/i;
const FINANCE = /banking|equity research|hedge fund|private equity/i;
const ACADEMIC = /professor|faculty|postdoc/i;

function categorize(pattern: string): ExclusionCategory {
  if (ENGINEERING.test(pattern)) return "engineering";
  if (FINANCE.test(pattern)) return "finance";
  if (ACADEMIC.test(pattern)) return "academic";
  return "other";
}

/**
 * Step 4, rule-based half: title patterns from the config. Judgement calls
 * (e.g. "Applied Scientist requiring production PyTorch", non-US) are left to
 * the Claude pass. Never excludes for seniority, licence or location.
 */
export function ruleExclusion(card: JobCard, config: SearchConfig): ExclusionCategory | null {
  return ruleMatch(card, config)?.category ?? null;
}

function ruleMatch(card: JobCard, config: SearchConfig): { category: ExclusionCategory; pattern: string } | null {
  const title = card.title.toLowerCase();
  for (const p of config.exclusions.device_field_specialist_patterns) {
    if (title.includes(p.toLowerCase().trim())) return { category: "device_sales", pattern: p };
  }
  for (const p of config.exclusions.title_patterns) {
    if (new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(card.title)) return { category: categorize(p), pattern: p };
  }
  return null;
}

export type ExclusionCounts = Record<ExclusionCategory, number>;

export const emptyCounts = (): ExclusionCounts => ({ engineering: 0, device_sales: 0, finance: 0, academic: 0, other: 0 });

export function screen(cards: JobCard[], config: SearchConfig): { kept: JobCard[]; excluded: ExclusionCounts; rejected: Rejection[] } {
  const excluded = emptyCounts();
  const kept: JobCard[] = [];
  const rejected: Rejection[] = [];
  for (const c of cards) {
    const m = ruleMatch(c, config);
    if (m) {
      excluded[m.category]++;
      rejected.push({ card: c, stage: "title exclusion", reason: `${m.category}: title contains "${m.pattern.trim()}"` });
    } else kept.push(c);
  }
  return { kept, excluded, rejected };
}
