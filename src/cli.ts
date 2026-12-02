import "dotenv/config";
import { loadConfig } from "./config.js";
import { openBrowser, retrieveQuery } from "./retrieve/linkedin.js";
import { runSearch } from "./run.js";
import { normalize } from "./normalize.js";
import { planWindow, todayIn } from "./window.js";

const [command = "run", ...args] = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

async function main() {
  switch (command) {
    case "run": {
      const result = await runSearch({
        source: flag("web") ? "web" : "browser",
        scorer: option("scorer") === "claude" ? "claude" : "rules",
        dryRun: flag("dry-run"),
        runDate: option("date"),
      });
      const top = result.report.split("## ★ Top 5 this run")[1]?.split("\n## ")[0] ?? "";
      console.log(`\n★ Top 5\n${top.trim()}`);
      break;
    }

    // Retrieval only, no Claude calls and no ledger changes: for checking that
    // LinkedIn still renders cards the parser understands.
    case "retrieve": {
      const config = loadConfig();
      const window = planWindow(config, todayIn(config.schedule.timezone));
      const query = option("query") ?? config.tracks[0]!.queries[0]!;
      const context = await openBrowser(!flag("headed"));
      try {
        const page = context.pages()[0] ?? (await context.newPage());
        const result = await retrieveQuery(page, config, query, window, option("location"));
        if (!result) {
          console.log("Not retrieved (sign-in wall or no results).");
          return;
        }
        const { cards, coverage } = result;
        const { fresh, already_seen, too_old } = normalize(cards, config.seen_job_ids, window);
        console.log(`${cards.length} cards · ${already_seen} already seen · ${too_old} older than window · ${fresh.length} new after merging`);
        console.log(`Coverage: ${coverage.reached_end ? "reached the end of results" : "stopped before the end"}; LinkedIn estimates ${coverage.estimate ?? "unknown"}`);
        console.table(cards.map((c) => ({ id: c.job_id, title: c.title.slice(0, 50), company: c.company.slice(0, 28), location: c.location.slice(0, 28), posted: c.posted ?? c.age_text })));
      } finally {
        await context.close();
      }
      break;
    }

    // Opens a visible browser on the agent's profile so you can sign in to LinkedIn
    // yourself. The agent never types credentials.
    case "login": {
      const context = await openBrowser(false);
      const page = context.pages()[0] ?? (await context.newPage());
      await page.goto("https://www.linkedin.com/login");
      console.log("Sign in to LinkedIn in the browser window, then close the window to save the session.");
      await new Promise<void>((resolve) => context.on("close", () => resolve()));
      break;
    }

    default:
      console.log("Usage: tsx src/cli.ts <run [--dry-run] [--scorer rules|claude] [--web] [--date YYYY-MM-DD] | retrieve [--query Q] [--headed] | login>");
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
