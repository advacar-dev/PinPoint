/**
 * Smoke Test: per-page query budgets (PP-7whay.5)
 *
 * Loads each page in `QUERY_BUDGETS` with the test-only query recorder on
 * (PP-7whay.1) and fails when the page's query count differs from its budget
 * or its sequential round trips exceed it. See `e2e/support/query-budgets.ts`
 * for why the first is exact and the second a ceiling.
 *
 * The counts are server-side, so the spec runs on one browser project. It
 * fetches each page's HTML directly: one request, one render, no prefetches.
 */

import { request as playwrightRequest } from "@playwright/test";
import { test, expect } from "../support/fixtures.js";
import { STORAGE_STATE } from "../support/auth-state.js";
import { getCollectionIdByName } from "../support/supabase-admin.js";
import {
  QUERY_BUDGETS,
  SEED_COLLECTION_NAME,
  type QueryBudget,
} from "../support/query-budgets.js";

/** Mirrors QUERY_TRACE_HEADER in src/lib/query-recorder/recorder.ts. */
const TRACE_HEADER = "x-pinpoint-query-trace";

interface QueryTraceSummary {
  queryCount: number;
  sequentialRoundTrips: number;
  pending: number;
}

function isQueryTraceSummary(value: unknown): value is QueryTraceSummary {
  return (
    typeof value === "object" &&
    value !== null &&
    "queryCount" in value &&
    typeof value.queryCount === "number" &&
    "sequentialRoundTrips" in value &&
    typeof value.sequentialRoundTrips === "number" &&
    "pending" in value &&
    typeof value.pending === "number"
  );
}

const NO_QUERIES: QueryTraceSummary = {
  queryCount: 0,
  sequentialRoundTrips: 0,
  pending: 0,
};

function parseSummary(body: unknown): QueryTraceSummary {
  if (!isQueryTraceSummary(body)) {
    throw new Error(`Unexpected recorder summary: ${JSON.stringify(body)}`);
  }
  return body;
}

function label(budget: QueryBudget): string {
  return `${budget.path} (${budget.viewer})`;
}

test.describe("Per-page query budgets", () => {
  test.skip(
    ({ browserName, isMobile }) => browserName !== "chromium" || isMobile,
    "Query counts are server-side: one desktop browser project covers them"
  );

  let collectionId = "";
  test.beforeAll(async () => {
    collectionId = await getCollectionIdByName(SEED_COLLECTION_NAME);
  });

  for (const budget of QUERY_BUDGETS) {
    test(label(budget), async ({ baseURL }, testInfo) => {
      const path = budget.path.replace(":collectionId", collectionId);
      const trace = `budget-${testInfo.testId}-${testInfo.retry}`;
      const context = await playwrightRequest.newContext({
        ...(baseURL !== undefined && { baseURL }),
        extraHTTPHeaders: { "x-skip-autologin": "true" },
        ...(budget.viewer === "admin" && {
          storageState: STORAGE_STATE.admin,
        }),
      });
      try {
        const page = await context.get(path, {
          headers: { [TRACE_HEADER]: trace },
          maxRedirects: 0,
        });
        expect(
          page.status(),
          `${label(budget)} should render, not redirect`
        ).toBe(200);

        const response = await context.get(
          `/api/test/query-recorder?trace=${encodeURIComponent(trace)}`
        );
        // A disabled recorder answers 404 with an empty body; an enabled one
        // answers 404 with a JSON error for a trace that sent no queries.
        const body: unknown = await response.json().catch(() => null);
        expect(
          response.ok() || (response.status() === 404 && body !== null),
          `Query recorder returned ${response.status()} with no body for ${label(budget)}. ` +
            "The web server must run with PINPOINT_QUERY_RECORDER=1 (playwright.config.ts sets it; a reused dev server may not have it)."
        ).toBe(true);
        const summary: QueryTraceSummary = response.ok()
          ? parseSummary(body)
          : NO_QUERIES;

        testInfo.annotations.push({
          type: "queries",
          description: `${summary.queryCount} queries, ${summary.sequentialRoundTrips} sequential round trips`,
        });
        expect(summary.pending, `${label(budget)} left queries unsettled`).toBe(
          0
        );
        expect
          .soft(
            summary.queryCount,
            `${label(budget)}: ${summary.queryCount} queries, budget ${budget.queries} ` +
              "(exact: lower the budget in e2e/support/query-budgets.ts when a page sends fewer)"
          )
          .toBe(budget.queries);
        expect
          .soft(
            summary.sequentialRoundTrips,
            `${label(budget)}: ${summary.sequentialRoundTrips} sequential round trips, budget ${budget.roundTrips}`
          )
          .toBeLessThanOrEqual(budget.roundTrips);
      } finally {
        await context.dispose();
      }
    });
  }
});
