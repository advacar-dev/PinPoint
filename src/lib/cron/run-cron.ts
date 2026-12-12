import "server-only";
import * as Sentry from "@sentry/nextjs";
import { NextResponse } from "next/server";
import { assertCronAuthorized } from "~/lib/cron/auth";
import { reportError } from "~/lib/observability/report-error";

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

  const checksIn =
    monitor !== undefined && process.env["VERCEL_ENV"] === "production";

  try {
    const body = checksIn
      ? await Sentry.withMonitor(monitor.slug, fn, monitor.config)
      : await fn();
    return NextResponse.json(body);
  } catch (err) {
    reportError(err, { action: actionName });
    return NextResponse.json(
      { error: "Cron job failed", action: actionName },
      { status: CRON_FAILURE_STATUS }
    );
  } finally {
    // Nothing else flushes after a route handler that returns normally, and
    // Vercel may freeze the function once the response is sent. A flush
    // failure must not replace the job's response, so it is swallowed.
    if (checksIn) {
      await Sentry.flush(CHECK_IN_FLUSH_TIMEOUT_MS).catch(() => false);
    }
  }
}
