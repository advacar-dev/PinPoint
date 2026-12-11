import { beforeEach, describe, expect, it, vi } from "vitest";
import { setupTestDb } from "~/test/setup/pglite";

const logMock = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));

const outage = vi.hoisted(() => ({ error: undefined as Error | undefined }));

vi.mock("~/lib/logger", () => ({ log: logMock }));

// Real SQL against PGlite, except while a test simulates the pooler refusing
// connections: the route only ever calls `db.execute`.
vi.mock("~/server/db", async () => {
  const { getTestDb } = await import("~/test/setup/pglite");
  const real = await getTestDb();
  return {
    db: {
      execute: (query: Parameters<typeof real.execute>[0]) =>
        outage.error ? Promise.reject(outage.error) : real.execute(query),
    },
  };
});

/** The route builds its probe at module load, so each test imports a fresh copy. */
async function loadGet(): Promise<() => Promise<Response>> {
  vi.resetModules();
  const { GET } = await import("~/app/api/health/db/route");
  return GET;
}

describe("GET /api/health/db (integration)", () => {
  setupTestDb();

  beforeEach(() => {
    vi.clearAllMocks();
    outage.error = undefined;
  });

  it("answers 200 with a bare verdict when the database answers", async () => {
    const GET = await loadGet();

    const response = await GET();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "ok" });
  });

  it("answers 503 without error detail when the query fails", async () => {
    outage.error = new Error(
      "(EMAXCONN) max client connections reached, limit: 200"
    );
    const GET = await loadGet();

    const response = await GET();

    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.text();
    expect(JSON.parse(body)).toEqual({ status: "unavailable" });
    expect(body).not.toContain("EMAXCONN");
    expect(logMock.warn).toHaveBeenCalledWith(
      { action: "health.db", reason: "error" },
      "Database health check failed"
    );
  });
});
