/**
 * Deterministic idempotency key the report draft store renders on the server
 * (SSR) and on the first client render, so the DOM attributes derived from it
 * (QuickReportGrid's `data-testid="machine-<key>"`, the row's `<key>-watch`
 * checkbox id, the Single form's hidden `idempotencyKey` input) match and React
 * does not log a hydration mismatch (PP-hqqib). The store's mount effect swaps
 * it for a fresh `crypto.randomUUID()` before any submit is possible.
 *
 * It is a valid UUIDv4 shape (not the nil UUID) so it passes `.uuid()` guards
 * if briefly persisted. The report schemas reject it, so a submit that somehow
 * carries it fails instead of deduping unrelated reports onto one issue.
 *
 * Kept dependency-free so server schemas and the client store can both import
 * it without pulling client-draft code into server validation.
 */
export const INITIAL_ENTRY_IDEMPOTENCY_KEY =
  "00000000-0000-4000-8000-000000000000";

/** User-facing message when a submit carries the placeholder key. */
export const PLACEHOLDER_KEY_MESSAGE =
  "The page is still loading. Please try again.";
