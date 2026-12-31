import nextEnv from "@next/env";
const { loadEnvConfig } = nextEnv;
import { defineConfig, devices } from "@playwright/test";
import { existsSync } from "node:fs";
import { join } from "node:path";

// Load .env.local using the same loader Next.js uses at runtime.
// Idempotent — safe if Playwright re-evaluates this config per project.
//
// `dev: true` is REQUIRED, not cosmetic. @next/env defaults `dev` to false,
// which makes loadEnvConfig load PRODUCTION env files (.env.production.local
// first, highest precedence). On a checkout that has a .env.production.local
// (the root checkout keeps one for prod ops), that silently points the entire
// E2E harness — including global-setup's `db:reset` / `supabase db reset` /
// migrate — at PRODUCTION. Forcing dev mode loads .env.local (local stack)
// and never touches .env.production.local. See PP-yso5 follow-up.
loadEnvConfig(process.cwd(), true);

// Worktree-aware: PORT is set per-worktree in .env.local by post-checkout hook
const port = Number(process.env["PORT"] ?? "3000");
const hostname = process.env["PLAYWRIGHT_HOST"] ?? "localhost";
const baseURL = `http://${hostname}:${port}`;
const webServerStdout = process.env["PLAYWRIGHT_STDOUT"] ?? "ignore";
const webServerStderr = process.env["PLAYWRIGHT_STDERR"] ?? "pipe";

// Which server the suite runs against (PP-izj5). Unset or `dev` keeps
// `next dev`, the default for local runs and preflight.
// `start` runs a production build (`next build && next start`), which CI's
// E2E jobs select so first-visit route compiles cannot eat the navigation
// timeout (PP-rj2x, PP-po96). Deliberately not keyed on `CI` so runners that
// set `CI=1` stay on `dev` unless `PLAYWRIGHT_WEB_SERVER=start` is set too.
const webServerMode = process.env["PLAYWRIGHT_WEB_SERVER"] ?? "dev";
if (webServerMode !== "dev" && webServerMode !== "start") {
  throw new Error(
    `PLAYWRIGHT_WEB_SERVER must be "dev" or "start", got "${webServerMode}"`
  );
}
const useProductionBuild = webServerMode === "start";
// When CI builds `.next` once and shares the artifact across E2E jobs,
// PLAYWRIGHT_SKIP_BUILD=1 runs `next start` directly against that build.
const skipBuild = process.env["PLAYWRIGHT_SKIP_BUILD"] === "1";
if (
  useProductionBuild &&
  skipBuild &&
  !existsSync(join(process.cwd(), ".next", "BUILD_ID"))
) {
  throw new Error(
    "PLAYWRIGHT_SKIP_BUILD=1 requires a prebuilt .next/BUILD_ID artifact"
  );
}
// Opt-in Supavisor transaction-pooler lane (PP-7whay.2): routes the Next.js
// app server through POSTGRES_POOLER_URL while global-setup, migrations,
// resets, and cleanup keep using POSTGRES_URL_NON_POOLING (direct Postgres).
const usePooler = process.env["PINPOINT_TEST_USE_POOLER"] === "1";
const poolerUrl = process.env["POSTGRES_POOLER_URL"];
if (usePooler && !poolerUrl) {
  throw new Error(
    "PINPOINT_TEST_USE_POOLER=1 requires POSTGRES_POOLER_URL to be set (check .env.local or setup-supabase pooler output)"
  );
}
// `next build` and `next start` load .env.production*, which the dev-mode
// loadEnvConfig above never reads. A checkout holding production env files
// would quietly mix production values into the E2E server, so refuse.
if (
  useProductionBuild &&
  [".env.production", ".env.production.local"].some((file) =>
    existsSync(join(process.cwd(), file))
  )
) {
  throw new Error(
    "PLAYWRIGHT_WEB_SERVER=start refuses to run in a checkout with .env.production or .env.production.local"
  );
}

console.log(
  `[playwright.config.ts] Resolved baseURL: ${baseURL} (web server: ${webServerMode}${skipBuild ? ", prebuilt" : ""}${usePooler ? ", db: pooler" : ""})`
);

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  globalSetup: "./e2e/global-setup.ts",

  // Spec files run in parallel across workers; tests within a single file run
  // sequentially so `beforeAll`/`let` fixtures inside a spec never race.
  fullyParallel: false,

  timeout: process.env["CI"] ? 60 * 1000 : 30 * 1000,
  expect: {
    timeout: process.env["CI"] ? 30 * 1000 : 10 * 1000,
  },

  forbidOnly: !!process.env["CI"],
  retries: process.env["CI"] ? 2 : 0,
  workers: process.env["CI"] ? 3 : 2,

  reporter: (() => {
    // Build reporter list at config-evaluation time so CLI --reporter= flags
    // are never needed (CLI flags override the config entirely, which drops html).
    type R = [string] | [string, Record<string, unknown>];
    if (!process.env["CI"]) {
      return [["line"], ["html", { open: "never" }]] as R[];
    }
    const reporters: R[] = [
      ["dot"],
      ["html", { open: "never" }],
      // GitHub Actions inline annotations — only useful in CI
      ["github"],
      // Enforces zero-skip / zero-unexpected-failure / non-gating Mobile Safari verdict
      ["./scripts/workflow/e2e-verdict-reporter.ts"],
    ];
    return reporters;
  })(),

  use: {
    baseURL,
    extraHTTPHeaders: { "x-skip-autologin": "true" },
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    actionTimeout: process.env["CI"] ? 30_000 : 5_000,
    navigationTimeout: 20 * 1000,
  },

  projects: [
    {
      name: "auth-setup",
      testDir: "./e2e",
      testMatch: "auth.setup.ts",
      fullyParallel: false, // Serialize to prevent Supabase cookie rotation races
      use: { ...devices["Desktop Chrome"] },
    },
    // Dedicated project for per-page query budgets (`smoke/query-budgets.spec.ts`).
    // CI runs `--project=query-budgets` in its own step before mutating browser
    // projects so query counts always observe a freshly seeded DB without a
    // budget regression skipping the rest of the browser suite.
    {
      name: "query-budgets",
      testDir: "./e2e",
      testMatch: "smoke/query-budgets.spec.ts",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1024, height: 768 },
      },
      dependencies: ["auth-setup"],
    },
    {
      name: "chromium",
      testIgnore: "smoke/query-budgets.spec.ts",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1024, height: 768 },
      },
      dependencies: ["auth-setup"],
    },
    {
      name: "firefox",
      testIgnore: "smoke/query-budgets.spec.ts",
      use: {
        ...devices["Desktop Firefox"],
        viewport: { width: 1024, height: 768 },
      },
      dependencies: ["auth-setup"],
    },
    {
      name: "Mobile Chrome",
      testIgnore: "smoke/query-budgets.spec.ts",
      use: { ...devices["Pixel 5"] },
      dependencies: ["auth-setup"],
    },
    {
      name: "Mobile Safari",
      testIgnore: "smoke/query-budgets.spec.ts",
      use: {
        ...devices["iPhone 12"],
        viewport: { width: 375, height: 812 },
      },
      retries: process.env["CI"] ? 3 : 1,
      timeout: process.env["CI"] ? 120 * 1000 : 60 * 1000,
      dependencies: ["auth-setup"],
    },
  ],

  webServer: {
    command: useProductionBuild
      ? skipBuild
        ? `pnpm exec next start --port ${port}`
        : `pnpm exec next build && pnpm exec next start --port ${port}`
      : `PORT=${port} pnpm run dev`,
    url: `${baseURL}/api/health`,
    // An explicit `start` or pooler run never reuses a running server: the one
    // already on the port is most likely a direct-Postgres dev server, which
    // would silently void the switch.
    reuseExistingServer:
      !process.env["CI"] && !useProductionBuild && !usePooler,
    // `next build` must finish inside this window too (about 35s on a CI
    // runner); a prebuilt `next start` or `next dev` only has to boot.
    timeout:
      useProductionBuild && !skipBuild
        ? 5 * 60 * 1000
        : process.env["CI"]
          ? 120 * 1000
          : 60 * 1000,
    stdout: (webServerStdout === "inherit" ? "pipe" : webServerStdout) as
      "pipe" | "ignore",
    stderr: (webServerStderr === "inherit" ? "pipe" : webServerStderr) as
      "pipe" | "ignore",
    ignoreHTTPSErrors: true,
    env: {
      PORT: String(port),
      MOCK_BLOB_STORAGE: useProductionBuild
        ? "true"
        : (process.env["MOCK_BLOB_STORAGE"] ?? ""),
      UNSUBSCRIBE_SIGNING_SECRET:
        process.env["UNSUBSCRIBE_SIGNING_SECRET"] ?? "",
      // The test-only query recorder (PP-7whay.1) behind the per-page query
      // budgets smoke spec (PP-7whay.5); inert unless a request sends a trace.
      PINPOINT_QUERY_RECORDER: "1",
      // PP-8mmji: never restore Turbopack's persistent dev cache for an E2E
      // run; a stale one on a long-lived runner wedges /login (see next.config.ts).
      PINPOINT_DISABLE_DEV_CACHE: "1",
      // `next start` runs with NODE_ENV=production. VERCEL_ENV=development
      // tells isProductionRuntime() (~/lib/runtime-env) this is not the
      // production deployment, so test-only behavior (fail-open rate limits,
      // localhost site URL, mock uploads) stays available.
      ...(useProductionBuild && { VERCEL_ENV: "development" }),
      // Supavisor transaction-pooler lane (PP-7whay.2): point the app server's
      // POSTGRES_URL at the local pooler without changing direct/admin tooling.
      ...(usePooler &&
        poolerUrl && {
          PINPOINT_TEST_USE_POOLER: "1",
          POSTGRES_POOLER_URL: poolerUrl,
          POSTGRES_URL: poolerUrl,
        }),
    },
  },
});
