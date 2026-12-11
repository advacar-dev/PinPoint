/**
 * Smoke Test: per-page query budgets (PP-7whay.5)
 *
 * Loads each page in `QUERY_BUDGETS` with the test-only query recorder on
 * (PP-7whay.1) and fails when the page's query count differs from its budget
 * or its sequential round trips exceed it (`e2e/support/query-budgets.ts`
 * says why the first is exact and the second a ceiling). Each page renders
 * at least three times: the query count must not change between renders, and
 * the round-trip count is the fewest seen, with extra renders while that is
 * still over the ceiling. The recorder holds every traced query
 * to a minimum latency (PP-7whay.7), so round trips measure what each query
 * waited for, not how fast the runner is. A render that reads higher than the
 * others means a sibling query was sent later than that latency, which a busy
 * runner can cause; the fewest across renders shrugs it off.
 *
 * The counts are server-side, so the spec runs on one browser project. It
 * fetches each page's HTML directly: one request, one render, no prefetches.
 */

import {
  request as playwrightRequest,
  type APIRequestContext,
} from "@playwright/test";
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

/**
 * Renders per page before the budget is judged. The count must agree across
 * all of them.
 */
const MIN_SAMPLES = 3;

/**
 * Most renders per page. A page is rendered again, up to this many times, while
 * its fewest round trips still exceed the ceiling. A stall between sending two
 * sibling queries longer than the recorder's minimum latency (a busy runner
 * pausing the server) makes them look sequential for that render, but a render
 * can never read fewer round trips than the page has, so one render at or under
 * the ceiling settles it. A page whose code really waits one more time reads
 * over the ceiling in every render and still fails.
 */
const MAX_SAMPLES = 8;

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

/** Render `path` once under `trace` and read back its query summary. */
async function measure(
  context: APIRequestContext,
  path: string,
  trace: string,
  name: string
): Promise<QueryTraceSummary> {
  const page = await context.get(path, {
    headers: { [TRACE_HEADER]: trace },
    maxRedirects: 0,
  });
  expect(page.status(), `${name} should render, not redirect`).toBe(200);

  const response = await context.get(
    `/api/test/query-recorder?trace=${encodeURIComponent(trace)}`
  );
  // A disabled recorder answers 404 with an empty body; an enabled one
  // answers 404 with a JSON error for a trace that sent no queries.
  const body: unknown = await response.json().catch(() => null);
  expect(
    response.ok() || (response.status() === 404 && body !== null),
    `Query recorder returned ${response.status()} with no body for ${name}. ` +
      "The web server must run with PINPOINT_QUERY_RECORDER=1 (playwright.config.ts sets it; a reused dev server may not have it)."
  ).toBe(true);
  const summary = response.ok() ? parseSummary(body) : NO_QUERIES;
  expect(summary.pending, `${name} left queries unsettled`).toBe(0);
  return summary;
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
      const name = label(budget);
      const path = budget.path.replace(":collectionId", collectionId);
      const context = await playwrightRequest.newContext({
        ...(baseURL !== undefined && { baseURL }),
        extraHTTPHeaders: { "x-skip-autologin": "true" },
        ...(budget.viewer === "admin" && {
          storageState: STORAGE_STATE.admin,
        }),
      });
      try {
        const samples: QueryTraceSummary[] = [];
        const fewestRoundTrips = () =>
          Math.min(...samples.map((summary) => summary.sequentialRoundTrips));
        for (let sample = 0; sample < MAX_SAMPLES; sample++) {
          if (
            sample >= MIN_SAMPLES &&
            fewestRoundTrips() <= budget.roundTrips
          ) {
            break;
          }
          const trace = `budget-${testInfo.testId}-${testInfo.retry}-${sample}`;
          samples.push(await measure(context, path, trace, name));
        }
        const counts = samples.map((summary) => summary.queryCount);
        const allRoundTrips = samples.map(
          (summary) => summary.sequentialRoundTrips
        );
        const roundTrips = fewestRoundTrips();
        testInfo.annotations.push({
          type: "queries",
          description: `queries ${counts.join("/")}, sequential round trips ${allRoundTrips.join("/")} (ceiling ${budget.roundTrips})`,
        });
        if (roundTrips < budget.roundTrips) {
          testInfo.annotations.push({
            type: "round-trip-slack",
            description: `${name}: measured ${roundTrips} round trips under a ceiling of ${budget.roundTrips}; a PR that adds a wait here is caught only past the ceiling. Lower the ceiling to ${roundTrips}.`,
          });
        }

        expect(
          new Set(counts).size,
          `${name}: query count changed between renders (${counts.join(", ")})`
        ).toBe(1);
        expect
          .soft(
            counts[0],
            `${name}: ${counts[0]} queries, budget ${budget.queries}`
          )
          .toBe(budget.queries);
        expect
          .soft(
            roundTrips,
            `${name}: ${roundTrips} sequential round trips (fewest of ${allRoundTrips.length} renders: ${allRoundTrips.join(", ")}), budget ${budget.roundTrips}`
          )
          .toBeLessThanOrEqual(budget.roundTrips);
      } finally {
        await context.dispose();
      }
    });
  }
});
