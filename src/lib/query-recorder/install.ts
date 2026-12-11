import "server-only";

import { headers } from "next/headers";
import {
  QUERY_TRACE_HEADER,
  installQueryRecorder,
  isQueryRecorderEnabled,
} from "~/lib/query-recorder/recorder";
import { db } from "~/server/db";

/**
 * Turns on the test-only query recorder (PP-7whay.1) for the runtime database
 * client when `PINPOINT_QUERY_RECORDER=1` outside production. The root layout
 * imports this module for its side effect, so the client is wrapped before any
 * page renders. It records page renders; a route handler or server action
 * may run on another copy of the database module in a production build, so
 * its queries are not guaranteed to be recorded.
 *
 * A query files under the `x-pinpoint-query-trace` header of the request that
 * sent it. Outside a request (cron, scripts) `headers()` refuses, and the
 * query is not recorded.
 */
function currentTraceId(): PromiseLike<string | null> {
  return headers().then(
    (requestHeaders) => requestHeaders.get(QUERY_TRACE_HEADER),
    () => null
  );
}

if (isQueryRecorderEnabled()) {
  installQueryRecorder(db.$client, currentTraceId);
}
