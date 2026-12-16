import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import {
  createDatabaseHealthCheck,
  resolveHealthCommit,
  runConcurrentDatabaseProbe,
} from "~/lib/health/database-check";
import { log } from "~/lib/logger";
import { db } from "~/server/db";

/**
 * Database liveness and post-promotion verification endpoint. `/` and
 * `/api/health` answered 200 through the 2026-12-10 pooler outage because
 * neither touches the database; this runs a small parallel batch of trivial
 * read queries through the runtime pool (validating basic pooler concurrency
 * and reply routing) and answers 503 when it fails or takes longer than 3 s.
 *
 * The 200 body carries only `{ status: "ok", commit }` where `commit` is the
 * 7-character `VERCEL_GIT_COMMIT_SHA` (or `"dev"` off Vercel) — zero secrets,
 * PII, error text, hostnames, or timings.
 *
 * A failure is not sent to Sentry: the 503 itself is the signal (the monitor
 * fails on it), and the same database errors already reach Sentry from the real
 * requests that hit them. It is logged for the Vercel log stream.
 */

export const dynamic = "force-dynamic";

const checkDatabase = createDatabaseHealthCheck({
  ping: () =>
    runConcurrentDatabaseProbe((probeId) =>
      db.execute(sql`select ${probeId} as probe`)
    ),
});

const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function GET(): Promise<NextResponse> {
  const result = await checkDatabase();
  if (result.healthy) {
    return NextResponse.json(
      { status: "ok", commit: resolveHealthCommit() },
      { headers: NO_STORE }
    );
  }
  log.warn(
    { action: "health.db", reason: result.reason },
    "Database health check failed"
  );
  return NextResponse.json(
    { status: "unavailable" },
    { status: 503, headers: NO_STORE }
  );
}
