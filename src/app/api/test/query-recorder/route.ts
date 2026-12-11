import { NextResponse, type NextRequest } from "next/server";

import {
  MAX_TRACES,
  getQueryTraceSummary,
  isQueryRecorderEnabled,
} from "~/lib/query-recorder/recorder";

export const dynamic = "force-dynamic";

/**
 * The query summary of one traced request (PP-7whay.1): GET with
 * `?trace=<id>`, the id the request sent in `x-pinpoint-query-trace`. 404
 * unless the test-only query recorder is on, and for a trace that recorded no
 * queries or was evicted (the recorder keeps the latest traces only).
 */
export function GET(request: NextRequest): Response {
  if (!isQueryRecorderEnabled()) {
    return new Response(null, { status: 404 });
  }
  const traceId = request.nextUrl.searchParams.get("trace");
  if (!traceId) {
    return NextResponse.json(
      { error: "Pass the trace id as ?trace=" },
      { status: 400 }
    );
  }
  const summary = getQueryTraceSummary(traceId);
  if (!summary) {
    return NextResponse.json(
      {
        error: `No queries recorded for this trace. Either the request sent none, or the trace was evicted: the recorder keeps the latest ${MAX_TRACES} traces.`,
      },
      { status: 404 }
    );
  }
  return NextResponse.json(summary);
}
