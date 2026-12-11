/**
 * Test-only per-request database query recorder (PP-7whay.1).
 *
 * It wraps a postgres.js client so that every query the client sends is
 * recorded with its start, end and row count, filed under the trace id of the
 * request that sent it. E2E tests send that id in the `x-pinpoint-query-trace`
 * request header and read the request's summary back from
 * `/api/test/query-recorder` once the page has loaded.
 *
 * Only awaited queries are recorded: the recorder patches the pending result's
 * `then`, and Drizzle awaits every query it sends. A query started some other
 * way (`execute()`, `stream()`, `cursor()`) is not counted.
 *
 * It never runs in production: `isQueryRecorderEnabled` requires an explicit
 * flag and refuses the production deployment and Vercel previews.
 */
import { isProductionRuntime, isVercelPreview } from "~/lib/runtime-env";
import {
  summarizeQueries,
  type QueryTraceSummary,
  type RecordedQuery,
} from "./summary";

/** The request header that names the trace a request's queries file under. */
export const QUERY_TRACE_HEADER = "x-pinpoint-query-trace";

/** The environment flag that turns the recorder on (`1` only). */
export const QUERY_RECORDER_FLAG = "PINPOINT_QUERY_RECORDER";

/**
 * How many traces the store keeps before dropping the oldest. Only traced
 * requests are stored, so a test reads its summary long before eviction.
 */
export const MAX_TRACES = 500;
/**
 * The least time a traced query takes to settle. The recorder holds a result
 * back until this long after its query was sent, so the summary measures
 * dependency depth rather than machine speed: two queries sent within this
 * long of each other overlap however fast the database answers, and a query
 * that waited for another still starts after it settles. Without the floor, a
 * local database answers in about a millisecond and a busy runner's code takes
 * longer than that between sending two sibling queries, so siblings read as
 * chained and the round trips vary from run to run. Production's database is
 * a network hop away, so a floor is closer to it than a local one is.
 */
export const MIN_QUERY_LATENCY_MS = 100;
/** How much of each query's SQL a summary keeps. */
const SQL_PREVIEW_LENGTH = 300;

/**
 * Whether the recorder may run here: the flag is `1`, this is not the
 * production deployment or a preview, and this is not `next build`. The E2E
 * production build (`next start` with `VERCEL_ENV=development`) qualifies.
 */
export function isQueryRecorderEnabled(): boolean {
  return (
    process.env[QUERY_RECORDER_FLAG] === "1" &&
    !isProductionRuntime() &&
    !isVercelPreview() &&
    process.env["NEXT_PHASE"] !== "phase-production-build"
  );
}

/**
 * The trace store. It lives on `globalThis` so the route handler that reads a
 * trace and the page render that wrote it share one store even when the
 * bundler gives them separate module instances.
 */
declare global {
  var __pinpointQueryTraces: Map<string, RecordedQuery[]> | undefined;
}

function traceStore(): Map<string, RecordedQuery[]> {
  globalThis.__pinpointQueryTraces ??= new Map<string, RecordedQuery[]>();
  return globalThis.__pinpointQueryTraces;
}

function fileUnderTrace(traceId: string, record: RecordedQuery): void {
  const store = traceStore();
  const records = store.get(traceId);
  if (records) {
    records.push(record);
    return;
  }
  store.set(traceId, [record]);
  // Maps iterate in insertion order, so the first key is the oldest trace.
  if (store.size > MAX_TRACES) {
    const oldest = store.keys().next().value;
    if (oldest !== undefined) store.delete(oldest);
  }
}

/** The summary of one trace's queries, or null when it recorded none. */
export function getQueryTraceSummary(
  traceId: string
): QueryTraceSummary | null {
  const records = traceStore().get(traceId);
  return records ? summarizeQueries(records) : null;
}

/**
 * The trace id of the request a query is sent in, or null outside a traced
 * request. Synchronous, so a query is filed under its trace the moment it is
 * sent and a summary read after the page loads sees every query.
 */
export type TraceIdLookup = () => string | null;

/** The lookup's answer, or null when it refuses. */
function safeTraceId(lookup: TraceIdLookup): string | null {
  try {
    return lookup();
  } catch {
    return null;
  }
}

const WRAPPED = Symbol.for("pinpoint.queryRecorder.wrapped");

function rowCount(result: unknown): number | null {
  return Array.isArray(result) ? result.length : null;
}

/** Wait until `floorMs` after `startedAt`; no wait when it has passed. */
function holdUntilFloor(startedAt: number, floorMs: number): Promise<void> {
  const remaining = startedAt + floorMs - performance.now();
  return remaining > 0
    ? new Promise<void>((resolve) => setTimeout(resolve, remaining))
    : Promise.resolve();
}

/**
 * Record the query when it is sent. postgres.js sends a query when its
 * pending result is first awaited, so the result's own `then` marks the start;
 * Drizzle's `.values()` returns the same object, so the patch survives it.
 */
function recordWhenSent(
  pending: object,
  sql: string,
  traceId: string | null,
  minLatencyMs: number
): void {
  const originalThen: unknown = Reflect.get(pending, "then");
  if (typeof originalThen !== "function") return;
  let sent = false;
  Object.defineProperty(pending, "then", {
    configurable: true,
    writable: true,
    value(onFulfilled?: unknown, onRejected?: unknown): unknown {
      if (sent) {
        return Reflect.apply(originalThen, pending, [onFulfilled, onRejected]);
      }
      sent = true;
      const record: RecordedQuery = {
        sql: sql.slice(0, SQL_PREVIEW_LENGTH),
        startedAt: performance.now(),
        endedAt: null,
        rows: null,
        failed: false,
      };
      if (traceId) fileUnderTrace(traceId, record);
      // Untraced queries are not recorded and not slowed.
      const floorMs = traceId ? minLatencyMs : 0;
      const settleAfterFloor = (settle: () => unknown): unknown =>
        floorMs > 0
          ? holdUntilFloor(record.startedAt, floorMs).then(settle)
          : settle();
      return Reflect.apply(originalThen, pending, [
        (result: unknown): unknown =>
          settleAfterFloor(() => {
            record.endedAt = performance.now();
            record.rows = rowCount(result);
            return typeof onFulfilled === "function"
              ? Reflect.apply(onFulfilled, undefined, [result])
              : result;
          }),
        (error: unknown): unknown =>
          settleAfterFloor(() => {
            record.endedAt = performance.now();
            record.failed = true;
            if (typeof onRejected === "function") {
              return Reflect.apply(onRejected, undefined, [error]);
            }
            throw error;
          }),
      ]);
    },
  });
}

/**
 * Wrap a client's `begin` or `savepoint` so the transaction client its
 * callback receives is recorded too.
 */
function wrapTransactionStarter(
  client: object,
  method: "begin" | "savepoint",
  lookupTraceId: TraceIdLookup,
  minLatencyMs: number
): void {
  const original: unknown = Reflect.get(client, method);
  if (typeof original !== "function") return;
  Object.defineProperty(client, method, {
    configurable: true,
    writable: true,
    value(...args: unknown[]): unknown {
      const callbackIndex = args.findIndex((arg) => typeof arg === "function");
      const callback = args[callbackIndex];
      if (typeof callback === "function") {
        args[callbackIndex] = (transactionClient: unknown): unknown => {
          if (typeof transactionClient === "function") {
            installQueryRecorder(
              transactionClient,
              lookupTraceId,
              minLatencyMs
            );
          }
          const result: unknown = Reflect.apply(callback, undefined, [
            transactionClient,
          ]);
          return result;
        };
      }
      return Reflect.apply(original, client, args);
    },
  });
}

/**
 * Wrap a postgres.js client (and the transaction clients it hands out) so
 * every query it sends through `unsafe`, the method Drizzle uses for all
 * queries, is recorded. Idempotent: a client is wrapped once.
 *
 * A traced query's result is held back until `minLatencyMs` after it was sent
 * (see `MIN_QUERY_LATENCY_MS`); the default of 0 holds nothing back.
 */
export function installQueryRecorder(
  client: object,
  lookupTraceId: TraceIdLookup,
  minLatencyMs = 0
): void {
  if (Reflect.get(client, WRAPPED) === true) return;
  const originalUnsafe: unknown = Reflect.get(client, "unsafe");
  if (typeof originalUnsafe !== "function") return;
  Object.defineProperty(client, WRAPPED, { value: true });
  Object.defineProperty(client, "unsafe", {
    configurable: true,
    writable: true,
    value(...args: unknown[]): unknown {
      const pending: unknown = Reflect.apply(originalUnsafe, client, args);
      if (typeof pending === "object" && pending !== null) {
        const sql = typeof args[0] === "string" ? args[0] : "";
        recordWhenSent(pending, sql, safeTraceId(lookupTraceId), minLatencyMs);
      }
      return pending;
    },
  });
  wrapTransactionStarter(client, "begin", lookupTraceId, minLatencyMs);
  wrapTransactionStarter(client, "savepoint", lookupTraceId, minLatencyMs);
}
