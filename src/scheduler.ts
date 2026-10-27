import "dotenv/config";
import cron from "node-cron";
import { loadConfig } from "./config.js";
import { runSearch } from "./run.js";

/** Build a cron expression from the config's schedule, e.g. Mon/Wed/Fri 07:00 -> "0 7 * * 1,3,5". */
export function cronFor(schedule: { days: string[]; time_local: string }): string {
  const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  const days = schedule.days.map((d) => {
    const i = DAYS.indexOf(d.slice(0, 3).toLowerCase());
    if (i < 0) throw new Error(`Unknown day in schedule: ${d}`);
    return i;
  });
  const [h, m] = schedule.time_local.split(":").map((n) => parseInt(n, 10));
  return `${m ?? 0} ${h} * * ${days.join(",")}`;
}

const isMain = process.argv[1]?.replace(/\\/g, "/").endsWith("src/scheduler.ts");
if (isMain) {
  const { schedule } = loadConfig();
  const expression = cronFor(schedule);
  cron.schedule(
    expression,
    async () => {
      try {
        await runSearch();
      } catch (err) {
        console.error(`Run failed: ${err instanceof Error ? err.message : err}`);
      }
    },
    { timezone: schedule.timezone, noOverlap: true, name: "job-search" },
  );
  console.log(`Scheduled "${expression}" (${schedule.timezone}). Leave this process running; Ctrl+C to stop.`);
}
