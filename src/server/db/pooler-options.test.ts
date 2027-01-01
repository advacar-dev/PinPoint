/**
 * Guard for the transaction-pooler client options (incident 2026-12-11).
 *
 * Supavisor before 2.10 drops or misroutes the reply to a pipelined query, so
 * every porsager client that can reach the `:6543` pooler must set
 * `max_pipeline: 1` (one query in flight per connection) alongside
 * `prepare: false` (PP-d8l8). A behaviour test would need Supavisor 2.9.x and
 * is timing-dependent, so these tests assert the options each client passes.
 * Write-up: https://claude.ai/artifact/WfEdNQ31KVdbPWGMRFA45Q
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const postgresCalls = vi.hoisted(() => [] as unknown[][]);

vi.mock("postgres", () => ({
  default: (...args: unknown[]) => {
    postgresCalls.push(args);
    return {};
  },
}));
vi.mock("drizzle-orm/postgres-js", () => ({
  drizzle: () => ({ transaction: vi.fn() }),
}));
vi.mock("server-only", () => ({}));

function lastOptions(): unknown {
  return postgresCalls.at(-1)?.[1];
}

beforeEach(() => {
  postgresCalls.length = 0;
  vi.resetModules();
});

describe("transaction-pooler client options", () => {
  it("runtime client turns off pipelining and bounds each query", async () => {
    vi.stubEnv("POSTGRES_URL", "postgresql://u:p@pooler.invalid:6543/postgres");
    Reflect.deleteProperty(globalThis, "conn");

    await import("~/server/db");

    expect(lastOptions()).toMatchObject({
      prepare: false,
      max_pipeline: 1,
      query_timeout: 7,
      ssl: "require",
    });
    vi.unstubAllEnvs();
  });

  it("script client forces TLS, max_pipeline: 1 and prepare: false over caller options", async () => {
    const { createScriptClient } =
      await import("../../../scripts/lib/pg-client.mjs");

    createScriptClient("postgresql://u:p@pooler.invalid:6543/postgres", {
      max: 1,
      max_pipeline: 100,
      prepare: true,
      ssl: false,
    });

    expect(lastOptions()).toMatchObject({
      max: 1,
      prepare: false,
      max_pipeline: 1,
      ssl: "require",
    });
  });

  it.each([
    ["postgresql://u:p@localhost:5432/postgres", undefined],
    ["postgresql://u:p@127.0.0.1:5432/postgres", undefined],
    ["postgresql://u:p@[::1]:5432/postgres", undefined],
    [
      "postgresql://u:p@db.example.com:5432/postgres?sslmode=disable",
      "require",
    ],
    ["postgresql://u:localhost@db.example.com:5432/postgres", "require"],
    [
      "postgresql://u:p@db.example.com:5432/postgres?sslmode=verify-full",
      "verify-full",
    ],
    [
      "postgresql://u:p@db.example.com:5432/postgres?sslrootcert=system",
      "verify-full",
    ],
    ["not a url", "require"],
  ])("TLS mode for %s", async (url, expected) => {
    const { databaseSsl } = await import("~/server/db/connection-security.mjs");

    expect(databaseSsl(url)).toBe(expected);
  });

  // These scripts open their client at import time and then run against a
  // real database, so their source is checked instead of importing them.
  it.each([
    "scripts/migrate-production.ts",
    "scripts/mark-migration-applied.ts",
  ])("%s opens its client with TLS and max_pipeline: 1", (path) => {
    const source = readFileSync(path, "utf8");
    const call = /postgres\(connectionString, \{[^}]*\}\)/.exec(source)?.[0];

    expect(call).toBeDefined();
    expect(call).toMatch(/max_pipeline: 1\b/);
    expect(call).toMatch(/prepare: false\b/);
    expect(call).toMatch(/ssl: databaseSsl\(connectionString\)/);
  });
});
