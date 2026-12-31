import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDatabaseHealthCheck,
  DATABASE_HEALTH_CONCURRENT_PROBES,
  resolveHealthCommit,
  runConcurrentDatabaseProbe,
} from "./database-check";

describe("createDatabaseHealthCheck", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("is healthy when the probe resolves", async () => {
    const check = createDatabaseHealthCheck({
      ping: () => Promise.resolve([]),
    });

    await expect(check()).resolves.toEqual({ healthy: true });
  });

  it("is unhealthy, with no error detail, when the probe rejects", async () => {
    const check = createDatabaseHealthCheck({
      ping: () =>
        Promise.reject(
          new Error("(EMAXCONN) max client connections reached, limit: 200")
        ),
    });

    const result = await check();

    expect(result).toEqual({ healthy: false, reason: "error" });
  });

  it("is unhealthy, and clears its timer, when the probe throws synchronously", async () => {
    const check = createDatabaseHealthCheck({
      ping: () => {
        throw new Error("client closed");
      },
    });

    await expect(check()).resolves.toEqual({ healthy: false, reason: "error" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is unhealthy once the probe takes longer than the timeout", async () => {
    const check = createDatabaseHealthCheck({
      ping: () => new Promise(() => undefined),
      timeoutMs: 3_000,
    });

    const pending = check();
    await vi.advanceTimersByTimeAsync(2_999);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toEqual({
      healthy: false,
      reason: "timeout",
    });
  });

  it("does not start another query while a timed-out one is still open", async () => {
    let clock = 0;
    let release: () => void = () => undefined;
    const ping = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        })
    );
    const check = createDatabaseHealthCheck({
      ping,
      timeoutMs: 3_000,
      cacheMs: 5_000,
      now: () => clock,
    });

    const first = check();
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(first).resolves.toEqual({ healthy: false, reason: "timeout" });

    clock += 5_000;
    await expect(check()).resolves.toEqual({
      healthy: false,
      reason: "timeout",
    });
    expect(ping).toHaveBeenCalledTimes(1);

    release();
    await vi.advanceTimersByTimeAsync(0);
    clock += 5_000;
    const recovered = check();
    await vi.advanceTimersByTimeAsync(0);
    release();
    await expect(recovered).resolves.toEqual({ healthy: true });
    expect(ping).toHaveBeenCalledTimes(2);
  });

  it("shares one probe between concurrent callers", async () => {
    const ping = vi.fn(() => Promise.resolve([]));
    const check = createDatabaseHealthCheck({ ping });

    await Promise.all([check(), check(), check()]);

    expect(ping).toHaveBeenCalledTimes(1);
  });

  it("reuses a result for the cache window, then probes again", async () => {
    let clock = 1_000;
    const ping = vi.fn(() => Promise.resolve([]));
    const check = createDatabaseHealthCheck({
      ping,
      cacheMs: 5_000,
      now: () => clock,
    });

    await check();
    clock += 4_999;
    await check();
    expect(ping).toHaveBeenCalledTimes(1);

    clock += 1;
    await check();
    expect(ping).toHaveBeenCalledTimes(2);
  });

  it("recovers on the next probe after a failure", async () => {
    let clock = 0;
    const ping = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValueOnce([]);
    const check = createDatabaseHealthCheck({
      ping,
      cacheMs: 5_000,
      now: () => clock,
    });

    await expect(check()).resolves.toEqual({ healthy: false, reason: "error" });
    clock += 5_000;
    await expect(check()).resolves.toEqual({ healthy: true });
  });
});

describe("resolveHealthCommit", () => {
  it("returns the 7-char lowercase prefix of a valid commit SHA", () => {
    expect(
      resolveHealthCommit("A1B2C3D4e5f60718293a4b5c6d7e8f9012345678")
    ).toBe("a1b2c3d");
    expect(resolveHealthCommit("  deadbeef  ")).toBe("deadbee");
  });

  it.each([undefined, "", "   ", "abc", "not-a-hex-sha", "ghijklm"])(
    "falls back to 'dev' for %o",
    (input) => {
      expect(resolveHealthCommit(input)).toBe("dev");
    }
  );
});

describe("runConcurrentDatabaseProbe", () => {
  it("runs all probes concurrently in parallel and succeeds on matching postgres-js and PGlite shapes", async () => {
    let active = 0;
    let peakActive = 0;
    const executeProbe = vi.fn(async (probeId: number) => {
      active += 1;
      peakActive = Math.max(peakActive, active);
      await Promise.resolve();
      active -= 1;
      return probeId === 1
        ? [{ probe: probeId }]
        : { rows: [{ probe: probeId }] };
    });

    await expect(
      runConcurrentDatabaseProbe(executeProbe)
    ).resolves.toBeUndefined();
    expect(executeProbe).toHaveBeenCalledTimes(
      DATABASE_HEALTH_CONCURRENT_PROBES
    );
    expect(peakActive).toBe(DATABASE_HEALTH_CONCURRENT_PROBES);
  });

  it("rejects if a pooler misroutes one query's reply to another probe", async () => {
    const executeProbe = vi.fn((probeId: number) =>
      Promise.resolve([{ probe: probeId === 1 ? 2 : probeId }])
    );

    await expect(runConcurrentDatabaseProbe(executeProbe)).rejects.toThrow(
      "Database health probe reply mismatch"
    );
  });

  it("fails closed when a probe returns an empty or missing row", async () => {
    const emptyArrayProbe = vi.fn(() => Promise.resolve([]));
    await expect(runConcurrentDatabaseProbe(emptyArrayProbe)).rejects.toThrow(
      "Database health probe reply mismatch"
    );

    const emptyRowsProbe = vi.fn(() => Promise.resolve({ rows: [] }));
    await expect(runConcurrentDatabaseProbe(emptyRowsProbe)).rejects.toThrow(
      "Database health probe reply mismatch"
    );
  });
});
