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
 * for the one before it. The recorder holds each traced query's result back
 * until `MIN_QUERY_LATENCY_MS` after it was sent, so two queries sent within
 * that long of each other count as siblings however fast the machine is, and a
 * query that waited for another counts as chained. The count therefore does not
 * move with runner speed. It is a ceiling, not an exact value: a page's real
 * depth may sit below it (the spec's annotation says by how much), and lowering
 * the number to the real depth makes the check catch one added wait. A PR that
 * removes a wait lowers it by hand.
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
  { path: "/dashboard", viewer: "admin", queries: 7, roundTrips: 2 },
  { path: "/dashboard", viewer: "anonymous", queries: 4, roundTrips: 1 },
  { path: "/m", viewer: "admin", queries: 14, roundTrips: 4 },
  { path: "/m", viewer: "anonymous", queries: 8, roundTrips: 2 },
  { path: "/m/settings-sheets", viewer: "admin", queries: 15, roundTrips: 4 },
  { path: "/m/stickers/print", viewer: "admin", queries: 12, roundTrips: 3 },
  { path: "/m/GDZ", viewer: "admin", queries: 16, roundTrips: 4 },
  { path: "/m/GDZ", viewer: "anonymous", queries: 7, roundTrips: 2 },
  { path: "/m/GDZ/i/3", viewer: "admin", queries: 7, roundTrips: 3 },
  { path: "/m/GDZ/i/3", viewer: "anonymous", queries: 3, roundTrips: 1 },
  { path: "/m/GDZ/maintenance", viewer: "admin", queries: 4, roundTrips: 3 },
  { path: "/m/GDZ/timeline", viewer: "admin", queries: 4, roundTrips: 3 },
  { path: "/m/GDZ/timeline", viewer: "anonymous", queries: 2, roundTrips: 2 },
  { path: "/issues", viewer: "admin", queries: 16, roundTrips: 5 },
  { path: "/issues", viewer: "anonymous", queries: 10, roundTrips: 3 },
  { path: "/issues/print", viewer: "admin", queries: 12, roundTrips: 4 },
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
    queries: 12,
    roundTrips: 4,
  },
  {
    path: "/c/tags/location/front-room/issues",
    viewer: "admin",
    queries: 20,
    roundTrips: 5,
  },
  {
    path: "/c/tags/manufacturer/williams",
    viewer: "admin",
    queries: 14,
    roundTrips: 5,
  },
  { path: "/c/:collectionId", viewer: "admin", queries: 22, roundTrips: 8 },
];
