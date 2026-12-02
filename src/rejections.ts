import type { JobCard } from "./types.js";

/** Why a retrieved job isn't in the report. Every one is written to reports/<date>-rejected.csv. */
export interface Rejection {
  card: JobCard;
  stage: "already seen" | "outside US" | "too old" | "title exclusion" | "scoring" | "full posting" | "not scored" | "report limit";
  reason: string;
}

export const rejectedName = (runDate: string) => `${runDate}-rejected.csv`;

/** Quote every field; a leading ' stops spreadsheets running posting text as a formula. */
const csv = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""').replace(/\s+/g, " ")}"`;

export function renderRejections(rejections: Rejection[]): string {
  const header = ["job_id", "stage", "reason", "title", "company", "location", "posted", "found_by", "url"];
  const rows = rejections.map((r) =>
    [r.card.job_id, r.stage, r.reason, r.card.title, r.card.company, r.card.location, r.card.posted ?? r.card.age_text, r.card.query, r.card.url].map(csv).join(","),
  );
  // BOM so Excel reads it as UTF-8.
  return "﻿" + [header.map(csv).join(","), ...rows].join("\r\n") + "\r\n";
}
