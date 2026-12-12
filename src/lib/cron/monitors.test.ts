/**
 * Unit test: a Sentry cron monitor's schedule matches the Vercel cron that
 * runs its job (PP-th3mj.13). A drifted schedule would make Sentry report
 * every run as missed, or miss real gaps.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { PINBALLMAP_SYNC_MONITOR } from "./monitors";

interface VercelCron {
  path: string;
  schedule: string;
}

function vercelCrons(): VercelCron[] {
  const raw: unknown = JSON.parse(
    readFileSync(join(process.cwd(), "vercel.json"), "utf8")
  );
  if (
    typeof raw !== "object" ||
    raw === null ||
    !("crons" in raw) ||
    !Array.isArray(raw.crons)
  ) {
    throw new Error("vercel.json has no crons array");
  }
  return raw.crons.filter(
    (entry): entry is VercelCron =>
      typeof entry === "object" &&
      entry !== null &&
      "path" in entry &&
      typeof entry.path === "string" &&
      "schedule" in entry &&
      typeof entry.schedule === "string"
  );
}

describe("Sentry cron monitors", () => {
  it("schedules the Pinball Map sync monitor exactly as vercel.json runs the job", () => {
    const cron = vercelCrons().find(
      (entry) => entry.path === "/api/cron/pinballmap-sync"
    );

    expect(cron?.schedule).toBe(PINBALLMAP_SYNC_MONITOR.config.schedule.value);
  });
});
