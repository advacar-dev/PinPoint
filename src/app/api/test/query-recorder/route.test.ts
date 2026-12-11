import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { installQueryRecorder } from "~/lib/query-recorder/recorder";
import { GET } from "./route";

function request(query: string): NextRequest {
  return new NextRequest(`http://localhost/api/test/query-recorder${query}`);
}

function enableRecorder(): void {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("NEXT_PHASE", "");
  vi.stubEnv("PINPOINT_QUERY_RECORDER", "1");
}

describe("GET /api/test/query-recorder", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is not found while the recorder is off", async () => {
    enableRecorder();
    vi.stubEnv("PINPOINT_QUERY_RECORDER", "");
    const response = GET(request("?trace=anything"));
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
  });

  it("is not found on the production deployment even with the flag", () => {
    enableRecorder();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "production");
    expect(GET(request("?trace=anything")).status).toBe(404);
  });

  it("asks for a trace id when none is given", () => {
    enableRecorder();
    expect(GET(request("")).status).toBe(400);
  });

  it("returns a recorded trace's summary", async () => {
    enableRecorder();
    const trace = `route-${crypto.randomUUID()}`;
    // A thenable rather than a native promise: `await` reads a native
    // promise's internal state without calling `then`, while postgres.js
    // queries are a Promise subclass whose `then` it does call.
    const client = {
      unsafe: (): PromiseLike<unknown[]> => ({
        then: (onFulfilled, onRejected) =>
          Promise.resolve([{ id: 1 }]).then(onFulfilled, onRejected),
      }),
    };
    installQueryRecorder(client, () => trace);
    await client.unsafe();
    await Promise.resolve();

    const response = GET(request(`?trace=${trace}`));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      queryCount: 1,
      sequentialRoundTrips: 1,
    });
  });

  it("is not found for a trace that recorded nothing", () => {
    enableRecorder();
    expect(GET(request("?trace=never-sent")).status).toBe(404);
  });
});
