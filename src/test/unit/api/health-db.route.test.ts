import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DATABASE_HEALTH_CONCURRENT_PROBES } from "~/lib/health/database-check";

const logMock = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));

const executeMock = vi.hoisted(() => vi.fn());

vi.mock("~/lib/logger", () => ({ log: logMock }));
vi.mock("~/server/db", () => ({
  db: { execute: executeMock },
}));

async function loadGet(): Promise<() => Promise<Response>> {
  vi.resetModules();
  const { GET } = await import("~/app/api/health/db/route");
  return GET;
}

describe("GET /api/health/db (unit)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns 200 with 7-char VERCEL_GIT_COMMIT_SHA and fires concurrent probes", async () => {
    vi.stubEnv(
      "VERCEL_GIT_COMMIT_SHA",
      "9f8e7d6c5b4a32109876543210abcdef12345678"
    );
    let callCount = 0;
    executeMock.mockImplementation(() => {
      callCount += 1;
      return Promise.resolve([{ probe: callCount }]);
    });

    const GET = await loadGet();
    const response = await GET();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      status: "ok",
      commit: "9f8e7d6",
    });
    expect(executeMock).toHaveBeenCalledTimes(
      DATABASE_HEALTH_CONCURRENT_PROBES
    );
  });

  it("defaults commit to 'dev' when VERCEL_GIT_COMMIT_SHA is unset", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "");
    let callCount = 0;
    executeMock.mockImplementation(() => {
      callCount += 1;
      return Promise.resolve([{ probe: callCount }]);
    });

    const GET = await loadGet();
    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok", commit: "dev" });
  });

  it("returns 503 with zero error text or PII when any concurrent probe fails", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "abcdef1234567890");
    executeMock
      .mockResolvedValueOnce([{ probe: 1 }])
      .mockRejectedValueOnce(
        new Error(
          "(EMAXCONN) max client connections reached for alice@example.com"
        )
      )
      .mockResolvedValueOnce([{ probe: 3 }]);

    const GET = await loadGet();
    const response = await GET();

    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const rawBody = await response.text();
    expect(JSON.parse(rawBody)).toEqual({ status: "unavailable" });
    expect(rawBody).not.toContain("EMAXCONN");
    expect(rawBody).not.toContain("alice@example.com");
    expect(logMock.warn).toHaveBeenCalledWith(
      { action: "health.db", reason: "error" },
      "Database health check failed"
    );
  });
});
