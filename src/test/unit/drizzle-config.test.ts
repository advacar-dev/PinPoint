// Loads the real drizzle.config.ts the way drizzle-kit does: the subcommand
// comes from process.argv, the address from the environment.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Keep the developer's own .env.local out of these cases.
vi.mock("@next/env", () => ({ loadEnvConfig: vi.fn() }));

const LOCAL_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const POOLED_URL = "postgresql://postgres:postgres@127.0.0.1:6543/postgres";
const CLOUD_URL =
  "postgresql://postgres:hunter2@db.example.supabase.co:5432/postgres";

const originalArgv = process.argv;

async function loadConfig(subcommand: string): Promise<object> {
  process.argv = ["node", "/repo/node_modules/drizzle-kit/bin.cjs", subcommand];
  vi.resetModules();
  const { default: config } = await import("../../../drizzle.config");
  return config;
}

beforeEach(() => {
  vi.stubEnv("POSTGRES_URL", undefined);
  vi.stubEnv("POSTGRES_URL_NON_POOLING", undefined);
  vi.stubEnv("DRIZZLE_FORCE_PRODUCTION", undefined);
});

afterEach(() => {
  process.argv = originalArgv;
  vi.unstubAllEnvs();
});

describe("drizzle.config.ts without a database address", () => {
  it("loads for generate, with no credentials", async () => {
    const config = await loadConfig("generate");
    expect(config).toMatchObject({ out: "./drizzle", dialect: "postgresql" });
    expect(config).not.toHaveProperty("dbCredentials");
  });

  it.each(["migrate", "studio", "pull", "up", "check"])(
    "still refuses %s",
    async (subcommand) => {
      await expect(loadConfig(subcommand)).rejects.toThrow(
        /POSTGRES_URL environment variable is required/
      );
    }
  );

  it("still refuses push as a banned command", async () => {
    await expect(loadConfig("push")).rejects.toThrow(/CORE-ARCH-009/);
  });
});

describe("drizzle.config.ts with a database address", () => {
  it.each(["generate", "migrate"])("passes it to %s", async (subcommand) => {
    vi.stubEnv("POSTGRES_URL", LOCAL_URL);
    expect(await loadConfig(subcommand)).toMatchObject({
      dbCredentials: { url: LOCAL_URL },
    });
  });

  it.each(["generate", "migrate"])(
    "refuses a pooled address with no direct one for %s",
    async (subcommand) => {
      vi.stubEnv("POSTGRES_URL", POOLED_URL);
      await expect(loadConfig(subcommand)).rejects.toThrow(
        /POSTGRES_URL_NON_POOLING is required/
      );
    }
  );

  it.each(["generate", "migrate"])(
    "refuses a cloud database for %s",
    async (subcommand) => {
      vi.stubEnv("POSTGRES_URL", CLOUD_URL);
      await expect(loadConfig(subcommand)).rejects.toThrow(/SAFETY/);
    }
  );

  it("refuses a cloud direct address for generate when POSTGRES_URL is unset", async () => {
    vi.stubEnv("POSTGRES_URL_NON_POOLING", CLOUD_URL);
    await expect(loadConfig("generate")).rejects.toThrow(/SAFETY/);
  });
});
