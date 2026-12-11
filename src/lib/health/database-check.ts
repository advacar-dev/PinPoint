import "server-only";

/** Longest a health probe waits for `select 1` before reporting unhealthy. */
export const DATABASE_HEALTH_TIMEOUT_MS = 3_000;

/**
 * How long one probe result answers every later request. The route is public,
 * so a flood of requests must not become a flood of pooler connections; an
 * uptime monitor polling once a minute never sees the cache.
 */
export const DATABASE_HEALTH_CACHE_MS = 5_000;

export interface DatabaseHealthCheckOptions {
  /** Runs the probe query; rejects when the database cannot answer. */
  ping: () => Promise<unknown>;
  timeoutMs?: number;
  cacheMs?: number;
  now?: () => number;
}

export type DatabaseHealthResult =
  | { readonly healthy: true }
  | { readonly healthy: false; readonly reason: "error" | "timeout" };

/**
 * Build a database liveness probe: healthy only if `ping` settles within the
 * timeout. Concurrent callers share one in-flight probe, and a finished result
 * is reused for `cacheMs`. The probe has no side effects and returns only a
 * verdict, so nothing about the database reaches the caller.
 */
export function createDatabaseHealthCheck(
  options: DatabaseHealthCheckOptions
): () => Promise<DatabaseHealthResult> {
  const {
    ping,
    timeoutMs = DATABASE_HEALTH_TIMEOUT_MS,
    cacheMs = DATABASE_HEALTH_CACHE_MS,
    now = Date.now,
  } = options;

  let inFlight: Promise<DatabaseHealthResult> | undefined;
  // True from the moment `ping` starts until it settles, even after the timeout
  // has already answered. A stalled pooler leaves the query open; starting a
  // new one every cache window would stack them on this public route and use up
  // the connections real requests need.
  let pingUnsettled = false;
  let cached: { result: DatabaseHealthResult; at: number } | undefined;

  async function probe(): Promise<DatabaseHealthResult> {
    if (pingUnsettled) return { healthy: false, reason: "timeout" };
    pingUnsettled = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<DatabaseHealthResult>((resolve) => {
      timer = setTimeout(
        () => resolve({ healthy: false, reason: "timeout" }),
        timeoutMs
      );
    });
    // `.then(ping)` turns a synchronous throw from `ping` into a rejection too.
    const query = Promise.resolve()
      .then(ping)
      .then(
        (): DatabaseHealthResult => ({ healthy: true }),
        (): DatabaseHealthResult => ({ healthy: false, reason: "error" })
      )
      .finally(() => {
        pingUnsettled = false;
      });
    try {
      return await Promise.race([query, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  return async function check(): Promise<DatabaseHealthResult> {
    if (cached && now() - cached.at < cacheMs) return cached.result;
    inFlight ??= probe()
      .then((result) => {
        cached = { result, at: now() };
        return result;
      })
      .finally(() => {
        inFlight = undefined;
      });
    return inFlight;
  };
}
