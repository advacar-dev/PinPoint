/**
 * The per-request query summary the test-only query recorder reports
 * (PP-7whay.1). Pure, so the arithmetic is unit-tested apart from the
 * postgres.js patch that collects the records.
 */

/** One database query a request ran, as the recorder saw it. */
export interface RecordedQuery {
  /** The SQL text, cut to a readable length. */
  sql: string;
  /** `performance.now()` when the query was sent. */
  startedAt: number;
  /** `performance.now()` when it settled; null while it is still running. */
  endedAt: number | null;
  /** Rows returned; null for a failed query or a result that is not rows. */
  rows: number | null;
  /** Whether the query rejected. */
  failed: boolean;
}

export interface QueryTraceSummary {
  /** Every query the request sent. */
  queryCount: number;
  /** The most queries sent and not yet settled at one moment. */
  maxInFlight: number;
  /**
   * The longest chain of queries that each started only after an earlier one
   * in the chain settled: the request's sequential database round trips.
   */
  sequentialRoundTrips: number;
  /** Queries that had not settled when the summary was taken. */
  pending: number;
  /** The queries in the order they were sent, times relative to the first. */
  queries: {
    sql: string;
    startMs: number;
    endMs: number | null;
    rows: number | null;
    failed: boolean;
    /** This query's position in its longest chain (1 = no wait). */
    roundTrip: number;
  }[];
}

/**
 * Summarize one request's queries. A query still running counts as in flight
 * until the end and never ends a chain, so a summary taken early undercounts
 * round trips rather than inventing them.
 */
export function summarizeQueries(
  records: readonly RecordedQuery[]
): QueryTraceSummary {
  const ordered = [...records].sort(
    (left, right) => left.startedAt - right.startedAt
  );

  // Ends sort before starts at the same instant: a query sent the moment
  // another settled waited for it rather than overlapping it.
  const events: { at: number; delta: 1 | -1 }[] = [];
  for (const query of ordered) {
    events.push({ at: query.startedAt, delta: 1 });
    if (query.endedAt !== null) events.push({ at: query.endedAt, delta: -1 });
  }
  events.sort((left, right) => left.at - right.at || left.delta - right.delta);
  let inFlight = 0;
  let maxInFlight = 0;
  for (const event of events) {
    inFlight += event.delta;
    maxInFlight = Math.max(maxInFlight, inFlight);
  }

  const roundTrips: number[] = [];
  ordered.forEach((query, index) => {
    let before = 0;
    for (let earlier = 0; earlier < index; earlier++) {
      const candidate = ordered[earlier];
      const candidateRoundTrip = roundTrips[earlier];
      if (
        candidate !== undefined &&
        candidateRoundTrip !== undefined &&
        candidate.endedAt !== null &&
        candidate.endedAt <= query.startedAt
      ) {
        before = Math.max(before, candidateRoundTrip);
      }
    }
    roundTrips.push(before + 1);
  });

  const origin = ordered[0]?.startedAt ?? 0;
  return {
    queryCount: ordered.length,
    maxInFlight,
    sequentialRoundTrips: Math.max(0, ...roundTrips),
    pending: ordered.filter((query) => query.endedAt === null).length,
    queries: ordered.map((query, index) => ({
      sql: query.sql,
      startMs: Math.round(query.startedAt - origin),
      endMs: query.endedAt === null ? null : Math.round(query.endedAt - origin),
      rows: query.rows,
      failed: query.failed,
      roundTrip: roundTrips[index] ?? 1,
    })),
  };
}
