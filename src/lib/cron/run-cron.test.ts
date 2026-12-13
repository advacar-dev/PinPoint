/**
 * Unit test: the shared cron route shell (PP-az4d.3, CORE-ARCH-015)
 *
 * Five cron routes used to catch their job's failure, `log.error` it and return
 * a 5xx, so a broken refresh never reached Sentry (Sentry auto-captures only
 * uncaught exceptions; PP-a5y). `runCron` is the one place that catch lives now.
 */

import * as Sentry from "@sentry/nextjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { reportError } from "~/lib/observability/report-error";

import { CRON_FAILURE_STATUS, type CronMonitor, runCron } from "./run-cron";

vi.mock("~/lib/observability/report-error", () => ({ reportError: vi.fn() }));
// Pass-through: what runCron owns is whether it checks in, not the SDK's check-in.
vi.mock("@sentry/nextjs", () => ({
  withMonitor: vi.fn((_slug: string, callback: () => unknown) => callback()),
  flush: vi.fn(() => Promise.resolve(true)),
}));
vi.mock("~/lib/logger", () => ({
  log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const SECRET = "test-cron-secret";

function cronRequest(token: string = SECRET): Request {
  return new Request("http://localhost/api/cron/example", {
    headers: { authorization: `Bearer ${token}` },
  });
}

const MONITOR: CronMonitor = {
  slug: "example-job",
  config: { schedule: { type: "crontab", value: "0 * * * *" } },
};

describe("runCron", () => {
  beforeEach(() => {
    vi.mocked(reportError).mockReset();
    vi.mocked(Sentry.withMonitor).mockClear();
    vi.mocked(Sentry.flush).mockClear();
    vi.stubEnv("CRON_SECRET", SECRET);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reports a throwing job to reportError and answers with the shared failure status", async () => {
    const failure = new Error("upstream exploded");

    const response = await runCron(cronRequest(), "example.job", () =>
      Promise.reject(failure)
    );

    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(failure, {
      action: "example.job",
    });
    expect(response.status).toBe(CRON_FAILURE_STATUS);
    expect(await response.json()).toEqual({
      error: "Cron job failed",
      action: "example.job",
    });
  });

  it("returns the job's body as JSON and reports nothing on success", async () => {
    const response = await runCron(cronRequest(), "example.job", () =>
      Promise.resolve({ ok: true, count: 3 })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, count: 3 });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("rejects a wrong bearer before the job runs", async () => {
    const job = vi.fn(() => Promise.resolve({ ok: true }));

    const response = await runCron(cronRequest("nope"), "example.job", job);

    expect(response.status).toBe(401);
    expect(job).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
  });

  describe("Sentry cron monitor", () => {
    it("checks a monitored job in with Sentry in production and flushes", async () => {
      vi.stubEnv("VERCEL_ENV", "production");

      const response = await runCron(
        cronRequest(),
        "example.job",
        () => Promise.resolve({ ok: true }),
        MONITOR
      );

      expect(response.status).toBe(200);
      expect(Sentry.withMonitor).toHaveBeenCalledWith(
        "example-job",
        expect.any(Function),
        MONITOR.config
      );
      expect(Sentry.flush).toHaveBeenCalledTimes(1);
    });

    it("keeps the failure report and status for a monitored job that throws", async () => {
      vi.stubEnv("VERCEL_ENV", "production");
      const failure = new Error("upstream exploded");

      const response = await runCron(
        cronRequest(),
        "example.job",
        () => Promise.reject(failure),
        MONITOR
      );

      expect(Sentry.withMonitor).toHaveBeenCalledTimes(1);
      expect(reportError).toHaveBeenCalledWith(failure, {
        action: "example.job",
      });
      expect(response.status).toBe(CRON_FAILURE_STATUS);
      expect(Sentry.flush).toHaveBeenCalledTimes(1);
    });

    it("returns the job's response when the flush rejects", async () => {
      vi.stubEnv("VERCEL_ENV", "production");
      vi.mocked(Sentry.flush).mockRejectedValueOnce(
        new Error("transport down")
      );

      const response = await runCron(
        cronRequest(),
        "example.job",
        () => Promise.resolve({ ok: true }),
        MONITOR
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
    });

    it.each([["preview"], ["development"], [""]])(
      "does not check in when VERCEL_ENV is %j",
      async (vercelEnv) => {
        vi.stubEnv("VERCEL_ENV", vercelEnv);

        const response = await runCron(
          cronRequest(),
          "example.job",
          () => Promise.resolve({ ok: true }),
          MONITOR
        );

        expect(response.status).toBe(200);
        expect(Sentry.withMonitor).not.toHaveBeenCalled();
        expect(Sentry.flush).not.toHaveBeenCalled();
      }
    );

    it("does not check in for a job without a monitor", async () => {
      vi.stubEnv("VERCEL_ENV", "production");

      await runCron(cronRequest(), "example.job", () =>
        Promise.resolve({ ok: true })
      );

      expect(Sentry.withMonitor).not.toHaveBeenCalled();
      expect(Sentry.flush).not.toHaveBeenCalled();
    });
  });
});
