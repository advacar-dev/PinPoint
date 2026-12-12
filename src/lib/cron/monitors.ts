import type { CronMonitor } from "~/lib/cron/run-cron";

/**
 * Sentry Crons monitor for the hourly Pinball Map sync, `/api/cron/pinballmap-sync`.
 * It is the plan's one cron monitor (PP-th3mj.13).
 *
 * The schedule must match the job's entry in `vercel.json`; `monitors.test.ts`
 * holds them together. A single failed run already reaches Sentry as an error
 * through `runCron`, so the monitor opens an issue only after two failed or
 * missed runs in a row. `maxRuntime` sits one minute above the route's
 * 120-second `maxDuration`.
 */
export const PINBALLMAP_SYNC_MONITOR = {
  slug: "pinballmap-sync",
  config: {
    schedule: { type: "crontab", value: "0 * * * *" },
    timezone: "Etc/UTC",
    checkinMargin: 5,
    maxRuntime: 3,
    failureIssueThreshold: 2,
    recoveryThreshold: 1,
  },
} as const satisfies CronMonitor;
