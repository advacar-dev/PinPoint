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
    vi.unstubAllGlobals();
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

  describe("pinpoint-ops heartbeat pings", () => {
    const OPS_URL = "https://pinpoint-ops.example.run.app";
    const OPS_SECRET = "heartbeat-secret-token";

    it("posts an ok heartbeat with durationMs in Vercel production when configured", async () => {
      vi.stubEnv("VERCEL_ENV", "production");
      vi.stubEnv("PINPOINT_OPS_URL", `${OPS_URL}/`);
      vi.stubEnv("PINPOINT_OPS_HEARTBEAT_SECRET", OPS_SECRET);
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response(JSON.stringify({ ok: true }), { status: 200 })
        );
      vi.stubGlobal("fetch", fetchMock);

      const response = await runCron(cronRequest(), "opdb.refresh", () =>
        Promise.resolve({ ok: true })
      );

      expect(response.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [calledUrl, calledInit] = fetchMock.mock.calls[0] ?? [];
      expect(calledUrl).toBe(`${OPS_URL}/cron-heartbeat`);
      expect(calledInit?.method).toBe("POST");
      expect(calledInit?.headers).toEqual({
        "X-Pinpoint-Ops-Token": OPS_SECRET,
        "Content-Type": "application/json",
      });
      expect(calledInit?.signal).toBeInstanceOf(AbortSignal);
      expect(typeof calledInit?.body).toBe("string");
      const rawBody =
        typeof calledInit?.body === "string" ? calledInit.body : "";
      const parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
      expect(parsedBody).toEqual({
        cronName: "opdb.refresh",
        status: "ok",
        durationMs: expect.any(Number),
      });
      expect(parsedBody).not.toHaveProperty("errorMessage");
    });

    it("posts an error heartbeat with only a safe error class/code (never raw err.message) when the job throws", async () => {
      vi.stubEnv("VERCEL_ENV", "production");
      vi.stubEnv("PINPOINT_OPS_URL", OPS_URL);
      vi.stubEnv("PINPOINT_OPS_HEARTBEAT_SECRET", OPS_SECRET);
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockImplementation(() =>
          Promise.resolve(
            new Response(JSON.stringify({ ok: true }), { status: 200 })
          )
        );
      vi.stubGlobal("fetch", fetchMock);

      const pgFailure = Object.assign(
        new Error("duplicate key for member@example.com?token=secret"),
        { name: "PostgresError", code: "23505" }
      );
      const response = await runCron(cronRequest(), "blob.cleanup", () =>
        Promise.reject(pgFailure)
      );

      expect(response.status).toBe(CRON_FAILURE_STATUS);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, calledInit] = fetchMock.mock.calls[0] ?? [];
      expect(typeof calledInit?.body).toBe("string");
      const rawBody =
        typeof calledInit?.body === "string" ? calledInit.body : "";
      const parsedBody = JSON.parse(rawBody) as {
        cronName: string;
        status: string;
        durationMs: number;
        errorMessage?: string;
      };
      expect(parsedBody.cronName).toBe("blob.cleanup");
      expect(parsedBody.status).toBe("error");
      expect(typeof parsedBody.durationMs).toBe("number");
      expect(parsedBody.errorMessage).toBe("PostgresError:23505");
      expect(rawBody).not.toContain("member@example.com");
      expect(rawBody).not.toContain("token=secret");

      // Plain Error and raw thrown string also never leak message text
      await runCron(cronRequest(), "blob.cleanup", () =>
        Promise.reject(
          new Error("sensitive@example.com", {
            cause: { code: "ETIMEDOUT" },
          })
        )
      );
      const [, secondInit] = fetchMock.mock.calls[1] ?? [];
      const secondRaw =
        typeof secondInit?.body === "string" ? secondInit.body : "";
      expect(JSON.parse(secondRaw)).toMatchObject({
        errorMessage: "Error:ETIMEDOUT",
      });
      expect(secondRaw).not.toContain("sensitive@example.com");

      await runCron(cronRequest(), "blob.cleanup", () =>
        Promise.reject(
          Object.assign(new Error("raw leaked@example.com string"), {
            name: "invalid name with spaces",
            code: "invalid code with spaces",
          })
        )
      );
      const [, thirdInit] = fetchMock.mock.calls[2] ?? [];
      const thirdRaw =
        typeof thirdInit?.body === "string" ? thirdInit.body : "";
      expect(JSON.parse(thirdRaw)).toMatchObject({
        errorMessage: "Error",
      });
      expect(thirdRaw).not.toContain("leaked@example.com");
    });

    it("swallows network timeouts and non-2xx responses without altering the cron HTTP response", async () => {
      vi.stubEnv("VERCEL_ENV", "production");
      vi.stubEnv("PINPOINT_OPS_URL", OPS_URL);
      vi.stubEnv("PINPOINT_OPS_HEARTBEAT_SECRET", OPS_SECRET);

      const rejectingFetch = vi
        .fn<typeof fetch>()
        .mockRejectedValue(new DOMException("Timed out", "TimeoutError"));
      vi.stubGlobal("fetch", rejectingFetch);

      const okResponse = await runCron(cronRequest(), "opdb.refresh", () =>
        Promise.resolve({ ok: true, count: 7 })
      );
      expect(okResponse.status).toBe(200);
      expect(await okResponse.json()).toEqual({ ok: true, count: 7 });

      const failingHttpFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("bad gateway", { status: 502 }));
      vi.stubGlobal("fetch", failingHttpFetch);

      const errResponse = await runCron(cronRequest(), "opdb.refresh", () =>
        Promise.reject(new Error("db hiccup"))
      );
      expect(errResponse.status).toBe(CRON_FAILURE_STATUS);
      expect(await errResponse.json()).toEqual({
        error: "Cron job failed",
        action: "opdb.refresh",
      });
    });

    it.each([["preview"], ["development"], [""]])(
      "does not send a heartbeat outside Vercel production (VERCEL_ENV=%j)",
      async (vercelEnv) => {
        vi.stubEnv("VERCEL_ENV", vercelEnv);
        vi.stubEnv("PINPOINT_OPS_URL", OPS_URL);
        vi.stubEnv("PINPOINT_OPS_HEARTBEAT_SECRET", OPS_SECRET);
        const fetchMock = vi.fn<typeof fetch>();
        vi.stubGlobal("fetch", fetchMock);

        const response = await runCron(cronRequest(), "opdb.refresh", () =>
          Promise.resolve({ ok: true })
        );

        expect(response.status).toBe(200);
        expect(fetchMock).not.toHaveBeenCalled();
      }
    );

    it("does not send a heartbeat when PINPOINT_OPS_URL or PINPOINT_OPS_HEARTBEAT_SECRET is unset", async () => {
      vi.stubEnv("VERCEL_ENV", "production");
      const fetchMock = vi.fn<typeof fetch>();
      vi.stubGlobal("fetch", fetchMock);

      vi.stubEnv("PINPOINT_OPS_URL", OPS_URL);
      vi.stubEnv("PINPOINT_OPS_HEARTBEAT_SECRET", "");
      await runCron(cronRequest(), "opdb.refresh", () =>
        Promise.resolve({ ok: true })
      );

      vi.stubEnv("PINPOINT_OPS_URL", "");
      vi.stubEnv("PINPOINT_OPS_HEARTBEAT_SECRET", OPS_SECRET);
      await runCron(cronRequest(), "opdb.refresh", () =>
        Promise.resolve({ ok: true })
      );

      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("does not send a heartbeat when the cron request is unauthorized", async () => {
      vi.stubEnv("VERCEL_ENV", "production");
      vi.stubEnv("PINPOINT_OPS_URL", OPS_URL);
      vi.stubEnv("PINPOINT_OPS_HEARTBEAT_SECRET", OPS_SECRET);
      const fetchMock = vi.fn<typeof fetch>();
      vi.stubGlobal("fetch", fetchMock);

      const response = await runCron(
        cronRequest("wrong-token"),
        "opdb.refresh",
        () => Promise.resolve({ ok: true })
      );

      expect(response.status).toBe(401);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
