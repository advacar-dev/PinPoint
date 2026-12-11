/**
 * Fail-closed database response integrity guards (post-Dec-10/11 Supavisor
 * pipelining incident defense-in-depth).
 *
 * If a connection pooler or wire driver ever misroutes a query reply between
 * two concurrent requests running the same query shape (identical PostgreSQL
 * `RowDescription`), column-shape checks alone cannot tell User A's row apart
 * from User B's row. Self-scoped reads select the ownership/key column(s) and
 * verify them here before returning data to callers or components.
 *
 * SECURITY (CORE-SEC-007): `DbResponseIntegrityError` carries ONLY structural,
 * non-PII metadata (`operation`, `reason`, and optional integer counts). It
 * NEVER embeds user IDs, emails, tokens, SQL parameters, or row values in its
 * message or public properties so uncaught throws and Sentry reports cannot
 * leak another member's data.
 */

export const DB_RESPONSE_INTEGRITY_CODE = "DB_RESPONSE_INTEGRITY" as const;

export type DbResponseIntegrityReason =
  | "row_ownership_mismatch"
  | "unexpected_row_count"
  | "column_count_mismatch"
  | "column_name_mismatch"
  | "column_oid_mismatch"
  | "command_mismatch";

export interface DbResponseIntegrityDetails {
  /** Stable call-site identifier (never user data, IDs, or SQL parameters). */
  operation: string;
  /** Structural failure class. */
  reason: DbResponseIntegrityReason;
  /** Optional expected row or column count (structural integer only). */
  expectedCount?: number | undefined;
  /** Optional observed row or column count (structural integer only). */
  actualCount?: number | undefined;
}

function formatIntegrityMessage(details: DbResponseIntegrityDetails): string {
  const { operation, reason, expectedCount, actualCount } = details;
  if (expectedCount !== undefined && actualCount !== undefined) {
    return (
      `Database response integrity check failed in ${operation} ` +
      `(${reason}: expected ${String(expectedCount)}, actual ${String(actualCount)})`
    );
  }
  if (actualCount !== undefined) {
    return (
      `Database response integrity check failed in ${operation} ` +
      `(${reason}: actual ${String(actualCount)})`
    );
  }
  return `Database response integrity check failed in ${operation} (${reason})`;
}

/**
 * Thrown when a database response violates its expected ownership or structural
 * contract. `sentryBeforeSend` in `~/lib/observability/sentry-policy` matches it
 * by `name` / `code` and tags the event `alert_tier: "p0"`; the alert rule that
 * pages on that tag is in `docs/runbooks/sentry-alert-best-effort.md`.
 * Only `row_ownership_mismatch` is thrown today. The structural reasons
 * (`column_*`, `command_mismatch`, `unexpected_row_count`) are reserved for the
 * planned RowDescription guard (PP-th3mj.6), which is not implemented yet.
 */
export class DbResponseIntegrityError extends Error {
  readonly code = DB_RESPONSE_INTEGRITY_CODE;
  readonly operation: string;
  readonly reason: DbResponseIntegrityReason;
  readonly expectedCount: number | undefined;
  readonly actualCount: number | undefined;

  constructor(details: DbResponseIntegrityDetails) {
    super(formatIntegrityMessage(details));
    this.name = "DbResponseIntegrityError";
    this.operation = details.operation;
    this.reason = details.reason;
    this.expectedCount = details.expectedCount;
    this.actualCount = details.actualCount;
  }
}

export type RowOwnershipExpectation<TRow extends object> =
  Partial<TRow> | ((row: TRow) => boolean);

const CANONICAL_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Compare an observed row column against an expected key value.
 *
 * PostgreSQL matches `uuid` columns case-insensitively and always returns
 * lowercase canonical UUIDs, so two canonical UUID strings that differ only in
 * hex case represent the same 128-bit identity. All other values (including
 * non-UUID text keys such as OAuth `clientId` or enum strings) compare
 * strictly with `Object.is`.
 */
export function ownershipValuesMatch(
  actual: unknown,
  expected: unknown
): boolean {
  if (Object.is(actual, expected)) return true;
  if (
    typeof actual === "string" &&
    typeof expected === "string" &&
    CANONICAL_UUID_RE.test(actual) &&
    CANONICAL_UUID_RE.test(expected)
  ) {
    return actual.toLowerCase() === expected.toLowerCase();
  }
  return false;
}

function matchesExpectedKeys<TRow extends object>(
  row: TRow,
  expected: Partial<TRow>
): boolean {
  const keys = Object.keys(expected);
  // Fail closed if a caller passes an empty expectation object `{}`.
  if (keys.length === 0) return false;
  for (const key of keys) {
    const expectedValue: unknown = Reflect.get(expected, key);
    const actualValue: unknown = Reflect.get(row, key);
    if (!ownershipValuesMatch(actualValue, expectedValue)) {
      return false;
    }
  }
  return true;
}

function rowMatches<TRow extends object>(
  row: TRow,
  expected: RowOwnershipExpectation<TRow>
): boolean {
  return typeof expected === "function"
    ? expected(row)
    : matchesExpectedKeys(row, expected);
}

/**
 * Assert that a single-row self-scoped lookup belongs to the expected owner or
 * key. Null/undefined (a 0-row miss) is allowed and returns without throwing;
 * any returned row that fails `expected` throws `DbResponseIntegrityError`.
 */
export function assertRowOwnership<TRow extends object>(
  operation: string,
  row: TRow | null | undefined,
  expected: RowOwnershipExpectation<TRow>
): void {
  if (row === null || row === undefined) return;
  if (!rowMatches(row, expected)) {
    // No counts: "expected 1, actual 0" would read as a missing row, when a
    // row did come back and belongs to someone else.
    throw new DbResponseIntegrityError({
      operation,
      reason: "row_ownership_mismatch",
    });
  }
}

/**
 * Assert that every row returned by a multi-row self-scoped read belongs to
 * the expected owner or key. An empty array passes; if one or more rows fail
 * `expected`, throws `DbResponseIntegrityError` with `expectedCount` set to
 * the total row count and `actualCount` set to the matching row count.
 */
export function assertRowsOwnership<TRow extends object>(
  operation: string,
  rows: readonly TRow[],
  expected: RowOwnershipExpectation<TRow>
): void {
  let matchingCount = 0;
  for (const row of rows) {
    if (rowMatches(row, expected)) {
      matchingCount += 1;
    }
  }
  if (matchingCount !== rows.length) {
    throw new DbResponseIntegrityError({
      operation,
      reason: "row_ownership_mismatch",
      expectedCount: rows.length,
      actualCount: matchingCount,
    });
  }
}
