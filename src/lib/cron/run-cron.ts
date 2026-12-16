import "server-only";
import * as Sentry from "@sentry/nextjs";
import { NextResponse } from "next/server";
import { assertCronAuthorized } from "~/lib/cron/auth";
import { log } from "~/lib/logger";
import { reportError } from "~/lib/observability/report-error";
import { isVercelProduction } from "~/lib/runtime-env";

/**
 * The one failure status every cron route returns when its job throws.
 *
 * Vercel does not retry a failed cron invocation (it records the response and
 * waits for the next scheduled tick), so the number is for humans reading the
 * log. 500 because the failure is ours to fix, whichever upstream it came from.
 */
export const CRON_FAILURE_STATUS = 500;

/** Sentry's upsert config for a cron monitor, as `withMonitor` accepts it. */
type SentryMonitorConfig = NonNullable<
  Parameters<typeof Sentry.withMonitor>[2]
>;

/**
 * A Sentry cron monitor for one job: the slug it checks in under and the
 * schedule Sentry expects it on. Sentry creates or updates the monitor from
 * this config on each check-in, so no Sentry UI setup is needed.
 */
export interface CronMonitor {
  slug: string;
  config: SentryMonitorConfig;
}

/** Wait for queued check-ins before Vercel may freeze the function. */
const CHECK_IN_FLUSH_TIMEOUT_MS = 2_000;

/** Timeout for best-effort dead-man heartbeat pings to `pinpoint-ops`. */
const HEARTBEAT_TIMEOUT_MS = 3_000;

/** Strict allowlist for safe error names / codes sent off-platform (CORE-SEC-007). */
const SAFE_ERROR_NAME_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const SAFE_ERROR_CODE_RE = /^[A-Za-z0-9_.-]{1,32}$/;

interface CronHeartbeatPayload {
  cronName: string;
  status: "ok" | "error";
  durationMs: number;
  errorMessage?: string;
}

function readSafeCodeField(obj: object): string | null {
  if ("code" in obj) {
    const raw = obj.code;
    if (typeof raw === "string" || typeof raw === "number") {
      const code = String(raw).trim();
      if (SAFE_ERROR_CODE_RE.test(code)) return code;
    }
  }
  return null;
}

function extractSafeErrorCode(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const direct = readSafeCodeField(value);
  if (direct) return direct;
  if (
    "cause" in value &&
    typeof value.cause === "object" &&
    value.cause !== null
  ) {
    return readSafeCodeField(value.cause);
  }
  return null;
}

/**
 * Formats a bounded, PII-free error class/code string for off-platform
 * heartbeat telemetry (CORE-SEC-007). Never includes raw `err.message` or
 * arbitrary thrown strings, which may contain member emails, query params, or
 * database row fragments; full scrubbed details stay in Sentry.
 */
function formatSafeHeartbeatError(err: unknown): string {
  const name =
    err instanceof Error && SAFE_ERROR_NAME_RE.test(err.name.trim())
      ? err.name.trim()
      : "Error";
  const code = extractSafeErrorCode(err);
  return code ? `${name}:${code}` : name;
}

/**
 * Best-effort dead-man watchdog ping to `pinpoint-ops` (`POST /cron-heartbeat`).
 * Strictly gated to Vercel production and requires both `PINPOINT_OPS_URL` and
 * `PINPOINT_OPS_HEARTBEAT_SECRET`. All failures are swallowed so a heartbeat
 * blip never alters the cron route's HTTP response.
 */
async function sendCronHeartbeat(payload: CronHeartbeatPayload): Promise<void> {
  if (!isVercelProduction()) return;

  const rawUrl = process.env["PINPOINT_OPS_URL"]?.trim();
  const secret = process.env["PINPOINT_OPS_HEARTBEAT_SECRET"]?.trim();
  if (!rawUrl || !secret) return;

  const baseUrl = rawUrl.replace(/\/+$/, "");

  try {
    const response = await fetch(`${baseUrl}/cron-heartbeat`, {
      method: "POST",
      headers: {
        "X-Pinpoint-Ops-Token": secret,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(HEARTBEAT_TIMEOUT_MS),
    });
    if (!response.ok) {
      log.warn(
        { action: payload.cronName, status: response.status },
        "Cron heartbeat rejected by pinpoint-ops"
      );
    }
  } catch (err) {
    log.warn(
      {
        action: payload.cronName,
        error: formatSafeHeartbeatError(err),
      },
      "Cron heartbeat failed"
    );
  }
}

/**
 * Shared shell for every `/api/cron/*` route: the CRON_SECRET gate, then the
 * job, with any thrown failure routed to `reportError` (CORE-ARCH-015, PP-a5y).
 *
 * A route that catches to return a clean response hides the failure from
 * Sentry, whose auto-capture only sees uncaught exceptions; a bare `log.error`
 * in the route's own catch made every failure of that job invisible to
 * monitoring. Routes do not catch: let the job throw and this wrapper reports.
 *
 * `fn` returns the JSON body of the success response. A job that finishes
 * without doing its work (an upstream failure surfaced as a result value
 * rather than a throw) must throw so it is reported too.
 *
 * A job given a `monitor` also checks in with Sentry Crons, so a run that never
 * happens, runs late or fails raises a monitor issue. Only production checks
 * in: a monitor has one schedule, and a manual run from a preview or a laptop
 * would read as an extra run. The plan includes one cron monitor, which the
 * hourly Pinball Map sync holds (PP-th3mj.13); the other jobs pass none.
 *
 * @param actionName Short identifier of the job, e.g. `"opdb.refresh"`. It is
 *   the `action` on the Sentry event and the log entry.
 */
export async function runCron(
  request: Request,
  actionName: string,
  fn: () => Promise<object>,
  monitor?: CronMonitor
): Promise<NextResponse> {
  const denied = assertCronAuthorized(request);
  if (denied) return denied;

  const checksIn = monitor !== undefined && isVercelProduction();
  const startedAt = Date.now();
  let heartbeatStatus: "ok" | "error" = "error";
  let heartbeatErrorMessage: string | undefined;

  try {
    const body = checksIn
      ? await Sentry.withMonitor(monitor.slug, fn, monitor.config)
      : await fn();
    heartbeatStatus = "ok";
    return NextResponse.json(body);
  } catch (err) {
    heartbeatErrorMessage = formatSafeHeartbeatError(err);
    reportError(err, { action: actionName });
    return NextResponse.json(
      { error: "Cron job failed", action: actionName },
      { status: CRON_FAILURE_STATUS }
    );
  } finally {
    // Nothing else flushes after a route handler that returns normally, and
    // Vercel may freeze the function once the response is sent. Flush and
    // heartbeat failures must not replace the job's response, so both are
    // swallowed and awaited in parallel.
    const durationMs = Math.max(0, Date.now() - startedAt);
    const sideEffects: Promise<unknown>[] = [
      sendCronHeartbeat({
        cronName: actionName,
        status: heartbeatStatus,
        durationMs,
        ...(heartbeatErrorMessage !== undefined
          ? { errorMessage: heartbeatErrorMessage }
          : {}),
      }),
    ];
    if (checksIn) {
      sideEffects.push(
        Sentry.flush(CHECK_IN_FLUSH_TIMEOUT_MS).catch(() => false)
      );
    }
    await Promise.allSettled(sideEffects);
  }
}
