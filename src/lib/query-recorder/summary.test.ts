import { describe, expect, it } from "vitest";
import { summarizeQueries, type RecordedQuery } from "./summary";

function query(
  startedAt: number,
  endedAt: number | null,
  rows: number | null = 1
): RecordedQuery {
  return { sql: `q${startedAt}`, startedAt, endedAt, rows, failed: false };
}

describe("summarizeQueries", () => {
  it("reports nothing for a request with no queries", () => {
    expect(summarizeQueries([])).toMatchObject({
      queryCount: 0,
      maxInFlight: 0,
      sequentialRoundTrips: 0,
      pending: 0,
      queries: [],
    });
  });

  it("counts parallel queries as one round trip", () => {
    const summary = summarizeQueries([query(0, 10), query(1, 12), query(2, 8)]);
    expect(summary.maxInFlight).toBe(3);
    expect(summary.sequentialRoundTrips).toBe(1);
  });

  it("counts each query that waited for the previous one", () => {
    const summary = summarizeQueries([
      query(0, 10),
      query(10, 20),
      query(25, 30),
    ]);
    expect(summary.maxInFlight).toBe(1);
    expect(summary.sequentialRoundTrips).toBe(3);
    expect(summary.queries.map((entry) => entry.roundTrip)).toEqual([1, 2, 3]);
  });

  it("follows the longest chain through a mix of fan-out and waits", () => {
    // Wave 1: a and b together. c waits for a only; d waits for c.
    const summary = summarizeQueries([
      query(0, 5), // a
      query(0, 40), // b, slow
      query(6, 10), // c, after a
      query(11, 15), // d, after c
    ]);
    expect(summary.sequentialRoundTrips).toBe(3);
    expect(summary.maxInFlight).toBe(2);
  });

  it("orders queries by start time and reports times from the first", () => {
    const summary = summarizeQueries([query(110, 130), query(100, 105, 7)]);
    expect(summary.queries[0]).toMatchObject({
      startMs: 0,
      endMs: 5,
      rows: 7,
    });
    expect(summary.queries[1]).toMatchObject({ startMs: 10, endMs: 30 });
  });

  it("keeps an unsettled query in flight and out of every chain", () => {
    const summary = summarizeQueries([query(0, null), query(5, 10)]);
    expect(summary.pending).toBe(1);
    expect(summary.maxInFlight).toBe(2);
    expect(summary.sequentialRoundTrips).toBe(1);
    expect(summary.queries[0]?.endMs).toBeNull();
  });
});
