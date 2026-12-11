import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDatabaseHealthCheck } from "./database-check";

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
