import "server-only";

import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import {
  MIN_QUERY_LATENCY_MS,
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
 * A traced query settles no sooner than `MIN_QUERY_LATENCY_MS` after it is
 * sent, so the round-trip count reflects what each query waited for, not how
 * fast the machine is.
 *
 * A query files under the `x-pinpoint-query-trace` header of the request that
 * sent it. The header is read from Next's request store rather than through
 * `headers()`: inside a cache scope or a static render `headers()` marks the
 * route dynamic or fails it, so the recorder would change what it measures.
 * Outside a request (cache scopes, static renders, cron, scripts) the query is
 * not recorded.
 */
function currentTraceId(): string | null {
  const store = workUnitAsyncStorage.getStore();
  return store?.type === "request"
    ? store.headers.get(QUERY_TRACE_HEADER)
    : null;
}

if (isQueryRecorderEnabled()) {
  installQueryRecorder(db.$client, currentTraceId, MIN_QUERY_LATENCY_MS);
}
