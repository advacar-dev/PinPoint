import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getQueryTraceSummary,
  installQueryRecorder,
  isQueryRecorderEnabled,
} from "./recorder";

/**
 * A stand-in for a postgres.js client: `unsafe` returns a lazy pending query
 * that runs only once awaited and whose `values()` returns itself, the two
 * behaviors the recorder's patch depends on.
 */
function fakeClient(results: Map<string, unknown[] | Error>) {
  const sent: string[] = [];
  class Pending {
    constructor(private readonly sql: string) {}
    values(): this {
      return this;
    }
    then(
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (error: unknown) => unknown
    ): Promise<unknown> {
      sent.push(this.sql);
      const result = results.get(this.sql) ?? [];
      const settled =
        result instanceof Error
          ? Promise.reject(result)
          : Promise.resolve(result);
      return settled.then(onFulfilled, onRejected);
    }
  }
  const client = {
    unsafe(sql: string): Pending {
      return new Pending(sql);
    },
    begin(callback: (tx: unknown) => unknown): unknown {
      const tx = Object.assign(() => undefined, {
        unsafe: (sql: string) => new Pending(sql),
      });
      return callback(tx);
    },
  };
  return { client, sent };
}

function uniqueTrace(): string {
  return `trace-${crypto.randomUUID()}`;
}

describe("installQueryRecorder", () => {
  it("records each query under the request's trace without changing results", async () => {
    const trace = uniqueTrace();
    const { client } = fakeClient(
      new Map([
        ["select 1", [{ a: 1 }]],
        ["select 2", [{ b: 1 }, { b: 2 }]],
      ])
    );
    installQueryRecorder(client, () => trace);

    const [first, second] = await Promise.all([
      client.unsafe("select 1").values(),
      client.unsafe("select 2").values(),
    ]);
    expect(first).toEqual([{ a: 1 }]);
    expect(second).toEqual([{ b: 1 }, { b: 2 }]);
    await Promise.resolve();

    const summary = getQueryTraceSummary(trace);
    expect(summary).toMatchObject({
      queryCount: 2,
      maxInFlight: 2,
      sequentialRoundTrips: 1,
      pending: 0,
    });
    expect(summary?.queries.map((query) => query.rows).sort()).toEqual([1, 2]);
  });

  it("counts sequential queries as separate round trips", async () => {
    const trace = uniqueTrace();
    const { client } = fakeClient(new Map());
    installQueryRecorder(client, () => trace);

    await client.unsafe("select a");
    await client.unsafe("select b");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(getQueryTraceSummary(trace)?.sequentialRoundTrips).toBe(2);
  });

  describe("with a minimum latency", () => {
    const FLOOR_MS = 40;
    const SIBLING_FLOOR_MS = 500;
    const pause = (ms: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, ms));

    it("reads siblings sent a few milliseconds apart as one round trip", async () => {
      const trace = uniqueTrace();
      const { client } = fakeClient(new Map());
      // The floor is far longer than the pause, so a busy test runner that
      // delays the pause's timer by tens of milliseconds still sends the
      // second query before the first settles.
      installQueryRecorder(client, () => trace, SIBLING_FLOOR_MS);

      // The fake database answers at once; without a floor the first sibling
      // would settle before the second is sent and the pair would read as
      // chained.
      const first = client.unsafe("select first");
      const firstDone = Promise.resolve(first).then(() => undefined);
      await pause(5);
      await Promise.all([firstDone, client.unsafe("select second")]);

      const summary = getQueryTraceSummary(trace);
      expect(summary).toMatchObject({
        queryCount: 2,
        maxInFlight: 2,
        sequentialRoundTrips: 1,
      });
    });

    it("still counts a query that waited for another as a later round trip", async () => {
      const trace = uniqueTrace();
      const { client } = fakeClient(new Map());
      installQueryRecorder(client, () => trace, FLOOR_MS);

      await client.unsafe("select first");
      await client.unsafe("select second");
      await client.unsafe("select third");

      expect(getQueryTraceSummary(trace)?.sequentialRoundTrips).toBe(3);
    });

    it("holds a traced result until the floor and passes a failure through", async () => {
      const trace = uniqueTrace();
      const failure = new Error("boom");
      const { client } = fakeClient(new Map([["select bad", failure]]));
      installQueryRecorder(client, () => trace, FLOOR_MS);

      const startedAt = performance.now();
      await expect(client.unsafe("select bad")).rejects.toBe(failure);

      expect(performance.now() - startedAt).toBeGreaterThanOrEqual(
        FLOOR_MS - 5
      );
      expect(getQueryTraceSummary(trace)?.queries[0]).toMatchObject({
        failed: true,
      });
    });

    it("does not slow a query sent outside a traced request", async () => {
      const { client } = fakeClient(new Map());
      installQueryRecorder(client, () => null, FLOOR_MS);

      const startedAt = performance.now();
      await client.unsafe("select untraced");

      expect(performance.now() - startedAt).toBeLessThan(FLOOR_MS);
    });
  });

  it("passes a failed query's error through and marks it failed", async () => {
    const trace = uniqueTrace();
    const failure = new Error("boom");
    const { client } = fakeClient(new Map([["select bad", failure]]));
    installQueryRecorder(client, () => trace);

    await expect(client.unsafe("select bad")).rejects.toBe(failure);
    await Promise.resolve();

    expect(getQueryTraceSummary(trace)?.queries[0]).toMatchObject({
      failed: true,
      rows: null,
    });
  });

  it("records queries inside a transaction", async () => {
    const trace = uniqueTrace();
    const { client } = fakeClient(new Map());
    installQueryRecorder(client, () => trace);

    await client.begin(async (tx) => {
      if (typeof tx === "function" && "unsafe" in tx) {
        const unsafe: unknown = tx.unsafe;
        if (typeof unsafe === "function") {
          await Reflect.apply(unsafe, tx, ["insert into t"]);
        }
      }
    });
    await Promise.resolve();

    expect(getQueryTraceSummary(trace)?.queries[0]?.sql).toBe("insert into t");
  });

  it("does not record a query sent outside a traced request", async () => {
    const { client, sent } = fakeClient(new Map());
    installQueryRecorder(client, () => {
      throw new Error("outside a request");
    });

    await client.unsafe("select untraced");

    expect(sent).toEqual(["select untraced"]);
  });

  it("wraps a client once, however often it is installed", async () => {
    const trace = uniqueTrace();
    const { client } = fakeClient(new Map());
    installQueryRecorder(client, () => trace);
    installQueryRecorder(client, () => trace);

    await client.unsafe("select once");
    await Promise.resolve();

    expect(getQueryTraceSummary(trace)?.queryCount).toBe(1);
  });
});

describe("isQueryRecorderEnabled", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ["flag set in next dev", { NODE_ENV: "development" }, "1", true],
    [
      "flag set in the E2E production build",
      { NODE_ENV: "production", VERCEL_ENV: "development" },
      "1",
      true,
    ],
    ["flag unset", { NODE_ENV: "development" }, undefined, false],
    ["flag not exactly 1", { NODE_ENV: "development" }, "true", false],
    [
      "Vercel production",
      { NODE_ENV: "production", VERCEL_ENV: "production" },
      "1",
      false,
    ],
    [
      "Vercel preview",
      { NODE_ENV: "production", VERCEL_ENV: "preview" },
      "1",
      false,
    ],
    ["off-Vercel next start", { NODE_ENV: "production" }, "1", false],
    [
      "next build",
      {
        NODE_ENV: "production",
        VERCEL_ENV: "development",
        NEXT_PHASE: "phase-production-build",
      },
      "1",
      false,
    ],
  ])("%s → %s", (_label, env, flag, expected) => {
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("NEXT_PHASE", "");
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    vi.stubEnv("PINPOINT_QUERY_RECORDER", flag);
    expect(isQueryRecorderEnabled()).toBe(expected);
  });
});
