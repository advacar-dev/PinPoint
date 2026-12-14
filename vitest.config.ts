import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { loadEnv } from "vite";
import path from "path";

export default defineConfig(({ mode }) => {
  // Load .env.local for tests
  const env = loadEnv(mode, process.cwd(), "");

  const usePooler =
    (process.env.PINPOINT_TEST_USE_POOLER ?? env.PINPOINT_TEST_USE_POOLER) ===
    "1";
  const poolerUrl = process.env.POSTGRES_POOLER_URL || env.POSTGRES_POOLER_URL;
  if (usePooler && !poolerUrl) {
    throw new Error(
      "PINPOINT_TEST_USE_POOLER=1 requires POSTGRES_POOLER_URL to be set (check .env.local or setup-supabase pooler output)"
    );
  }
  const directPostgresUrl =
    process.env.POSTGRES_URL_NON_POOLING || env.POSTGRES_URL_NON_POOLING;
  const resolvedPostgresUrl = usePooler
    ? poolerUrl
    : process.env.POSTGRES_URL || env.POSTGRES_URL;

  return {
    plugins: [react()],
    test: {
      globals: true,
      environment: "node",
      setupFiles: ["./src/test/setup.ts"],
      env: {
        ...env,
        // Pass through POSTGRES_URL if available (omit to let setup.ts fallback work).
        // When PINPOINT_TEST_USE_POOLER=1, route POSTGRES_URL through Supavisor
        // while keeping POSTGRES_URL_NON_POOLING on direct Postgres (PP-7whay.2).
        ...(resolvedPostgresUrl ? { POSTGRES_URL: resolvedPostgresUrl } : {}),
        ...(directPostgresUrl
          ? { POSTGRES_URL_NON_POOLING: directPostgresUrl }
          : {}),
        ...(poolerUrl ? { POSTGRES_POOLER_URL: poolerUrl } : {}),
        ...(usePooler ? { PINPOINT_TEST_USE_POOLER: "1" } : {}),
      },
      coverage: {
        provider: "v8",
        reporter: ["text", "json", "html", "lcov"],
        include: ["src/**/*.{ts,tsx}"],
        exclude: [
          "src/**/*.test.{ts,tsx}",
          "src/test/**",
          "src/app/**", // Server Components tested via E2E
          "src/components/ui/**", // shadcn/ui library components
          "**/*.d.ts",
          "**/types.ts",
          "**/*.config.{ts,js}",
        ],
        // No thresholds enforced in CI
      },
      // Project-based test suites
      projects: [
        {
          extends: true,
          test: {
            name: "unit",
            environment: "jsdom",
            include: [
              "src/**/*.test.ts",
              "src/**/*.test.tsx",
              "scripts/**/*.test.ts",
            ],
            exclude: ["src/test/integration/**"],
          },
        },
        {
          extends: true,
          test: {
            name: "integration",
            include: [
              "src/test/integration/**/*.test.ts",
              "src/test/integration/**/*.test.tsx",
            ],
            exclude: ["src/test/integration/supabase/**"],
            // Forwards `~/server/db` to worker-scoped PGlite for every file
            // in this project; merged after the root setup file. A file opts
            // out with its own vi.mock or vi.unmock("~/server/db").
            setupFiles: ["./src/test/setup/integration-db.ts"],
          },
        },
        {
          extends: true,
          test: {
            name: "integration-supabase",
            include: [
              "src/test/integration/supabase/**/*.test.ts",
              "src/test/integration/supabase/**/*.test.tsx",
            ],
            // PGlite WASM init in beforeAll can exceed the default 10s
            // under host pressure (concurrent CI jobs, cold OrbStack, other
            // local test runs). PP-pblt removed the same-preflight contention
            // by serializing `test:integration` and `test:integration:supabase`,
            // but the defensive 30s ceiling stays so init has slack under
            // unrelated load.
            hookTimeout: 30000,
          },
        },
      ],
    },
    resolve: {
      alias: {
        "~": path.resolve(import.meta.dirname, "./src"),
        // server-only is a Next.js convention that errors in client bundles.
        // In Vitest (Node.js), we resolve it to an empty module.
        "server-only": path.resolve(
          import.meta.dirname,
          "./src/test/mocks/server-only.ts"
        ),
      },
    },
  };
});
