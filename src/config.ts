import fs from "node:fs";
import path from "node:path";
import type { SearchConfig } from "./types.js";

export const DATA_DIR = path.resolve(process.env.JOB_AGENT_DATA_DIR ?? "data");
export const REPORTS_DIR = path.resolve(process.env.JOB_AGENT_REPORTS_DIR ?? "reports");
export const BROWSER_PROFILE_DIR = path.resolve(process.env.JOB_AGENT_BROWSER_PROFILE ?? ".browser-profile");

export const configPath = () => path.join(DATA_DIR, "search-config.json");
export const briefPath = () => path.join(DATA_DIR, "candidate-brief.md");

export function loadConfig(file = configPath()): SearchConfig {
  return JSON.parse(fs.readFileSync(file, "utf8")) as SearchConfig;
}

export function loadBrief(file = briefPath()): string {
  return fs.readFileSync(file, "utf8");
}

/** Write via a temp file so a crash mid-write can't corrupt the ledger. */
export function saveConfig(config: SearchConfig, file = configPath()): void {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
}
