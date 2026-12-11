/**
 * Per-page database query budgets (PP-7whay.5), asserted by
 * `e2e/smoke/query-budgets.spec.ts` against the seed data.
 *
 * `queries` is the number of queries one render of the page sends. It is
 * exact: the spec fails when a page sends more, and also when it sends fewer,
 * so a PR that removes a query lowers the page's budget in the same PR (the
 * PP-90to2 query fixes do this).
 *
 * `roundTrips` is a ceiling on the longest chain of queries that each waited
 * for the one before it, the fewest seen across three renders. It is measured
 * from timing, so it depends on where it runs: a fast database lets one query
 * finish before a sibling starts, which then counts as chained. The ceiling is
 * CI's count, where the database is local; a slower database measures the
 * same or fewer. A PR that removes a wait lowers it by hand.
 *
 * Raising either number is a reviewed diff: say in the PR why the page needs
 * the extra query or wait.
 *
 * Admin pages are signed in as the seeded admin; anonymous pages are signed
 * out. `:collectionId` is the seeded demo collection.
 */

export const SEED_COLLECTION_NAME = "APC Tournament Bank";

export interface QueryBudget {
  path: string;
  viewer: "admin" | "anonymous";
  queries: number;
  roundTrips: number;
}

export const QUERY_BUDGETS: readonly QueryBudget[] = [
  { path: "/", viewer: "admin", queries: 2, roundTrips: 2 },
  { path: "/", viewer: "anonymous", queries: 0, roundTrips: 0 },
  { path: "/dashboard", viewer: "admin", queries: 10, roundTrips: 2 },
  { path: "/dashboard", viewer: "anonymous", queries: 5, roundTrips: 1 },
  { path: "/m", viewer: "admin", queries: 14, roundTrips: 4 },
  { path: "/m", viewer: "anonymous", queries: 8, roundTrips: 2 },
  { path: "/m/settings-sheets", viewer: "admin", queries: 15, roundTrips: 4 },
  { path: "/m/stickers/print", viewer: "admin", queries: 12, roundTrips: 3 },
  { path: "/m/GDZ", viewer: "admin", queries: 16, roundTrips: 9 },
  { path: "/m/GDZ", viewer: "anonymous", queries: 12, roundTrips: 6 },
  { path: "/m/GDZ/i/3", viewer: "admin", queries: 7, roundTrips: 3 },
  { path: "/m/GDZ/i/3", viewer: "anonymous", queries: 3, roundTrips: 1 },
  { path: "/m/GDZ/maintenance", viewer: "admin", queries: 6, roundTrips: 4 },
  { path: "/m/GDZ/timeline", viewer: "admin", queries: 6, roundTrips: 3 },
  { path: "/m/GDZ/timeline", viewer: "anonymous", queries: 4, roundTrips: 3 },
  { path: "/issues", viewer: "admin", queries: 17, roundTrips: 6 },
  { path: "/issues", viewer: "anonymous", queries: 11, roundTrips: 4 },
  { path: "/issues/print", viewer: "admin", queries: 16, roundTrips: 6 },
  { path: "/c/tags", viewer: "admin", queries: 7, roundTrips: 3 },
  { path: "/c/tags", viewer: "anonymous", queries: 5, roundTrips: 2 },
  {
    path: "/c/tags/location/front-room",
    viewer: "admin",
    queries: 18,
    roundTrips: 6,
  },
  {
    path: "/c/tags/location/front-room",
    viewer: "anonymous",
    queries: 10,
    roundTrips: 5,
  },
  {
    path: "/c/tags/location/front-room/timeline",
    viewer: "admin",
    queries: 13,
    roundTrips: 4,
  },
  {
    path: "/c/tags/location/front-room/issues",
    viewer: "admin",
    queries: 21,
    roundTrips: 6,
  },
  {
    path: "/c/tags/manufacturer/williams",
    viewer: "admin",
    queries: 14,
    roundTrips: 5,
  },
  { path: "/c/:collectionId", viewer: "admin", queries: 22, roundTrips: 8 },
];
