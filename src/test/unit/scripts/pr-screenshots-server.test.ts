// @vitest-environment node

// Which server pr-screenshots.mjs shoots. The full stack's sign-in step resets
// a Supabase database, so the case that matters most is that nothing but this
// checkout's own full stack is ever identified as "full".

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { findRunning } from "../../../../scripts/dev-lite/run-state.mjs";
import {
  chooseServer,
  identifyBackend,
  waitForServer,
} from "../../../../scripts/workflow/screenshot-server.mjs";

const servers: Server[] = [];
const tmpDirs: string[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const dir of tmpDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function serve(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Expected a TCP address");
  }
  return `http://127.0.0.1:${String(address.port)}`;
}

const backend = (name: string): Promise<string> =>
  serve((_req, res) => res.end(JSON.stringify({ name })));

/** A site whose policy names its Supabase URL, as src/proxy.ts writes it. */
const site = (supabaseUrl: string): Promise<string> =>
  serve((_req, res) => {
    res.setHeader(
      "Content-Security-Policy",
      `default-src 'self'; connect-src 'self' ${supabaseUrl} http://127.0.0.1:* http://localhost:*; object-src 'none';`
    );
    res.end();
  });

function writeState(state: unknown): string {
  const dir = mkdtempSync(path.join(tmpdir(), "dev-lite-state-"));
  tmpDirs.push(dir);
  const file = path.join(dir, "running.json");
  writeFileSync(file, JSON.stringify(state));
  return file;
}

describe("chooseServer", () => {
  const lite = {
    pid: 1,
    apiUrl: "http://127.0.0.1:15000",
    siteUrl: "http://localhost:4000",
  };

  it("uses dev:lite when it is running, and names the other candidate", () => {
    expect(
      chooseServer({ shellPort: undefined, lite, envPort: "3010" })
    ).toMatchObject({
      baseUrl: "http://localhost:4000",
      otherUrl: "http://localhost:3010",
    });
  });

  it("uses the full stack's port when dev:lite is not running", () => {
    const pick = (envPort: string | undefined) =>
      chooseServer({ shellPort: undefined, lite: null, envPort }).baseUrl;
    expect(pick("3010")).toBe("http://localhost:3010");
    expect(pick(undefined)).toBe("http://localhost:3000");
  });

  it("lets PORT in the shell override a running dev:lite", () => {
    expect(
      chooseServer({ shellPort: "3010", lite, envPort: "3010" }).baseUrl
    ).toBe("http://localhost:3010");
  });

  it("does not fall through to another server while dev:lite starts", () => {
    expect(() =>
      chooseServer({ shellPort: undefined, lite: { pid: 1 }, envPort: "3010" })
    ).toThrow(/still starting/);
  });
});

describe("identifyBackend", () => {
  it("recognizes dev:lite even when this checkout also has a stack", async () => {
    const apiUrl = await backend("dev-lite");
    expect(await identifyBackend(await site(apiUrl), apiUrl)).toEqual({
      kind: "lite",
      apiUrl,
    });
  });

  it("recognizes this checkout's full stack", async () => {
    const stackUrl = await backend("GoTrue");
    expect(await identifyBackend(await site(stackUrl), stackUrl)).toEqual({
      kind: "full",
    });
  });

  it("refuses a server that uses another stack, or none it can name", async () => {
    const otherStack = await backend("GoTrue");
    const refusal = /does not belong to this checkout.*pnpm run dev:lite/;
    await expect(
      identifyBackend(await site(otherStack), "http://127.0.0.1:1")
    ).rejects.toThrow(refusal);
    await expect(
      identifyBackend(await site(otherStack), undefined)
    ).rejects.toThrow(refusal);
    await expect(
      identifyBackend(await site(""), "http://127.0.0.1:1")
    ).rejects.toThrow(refusal);
  });
});

describe("waitForServer", () => {
  it("names the no-Docker command when nothing answers", async () => {
    await expect(waitForServer("http://127.0.0.1:1", 0)).rejects.toThrow(
      /No PinPoint server answers.*pnpm run dev:lite/
    );
  });
});

describe("findRunning", () => {
  it("returns the state of a live dev:lite", async () => {
    const state = {
      pid: process.pid,
      apiUrl: await backend("dev-lite"),
      siteUrl: "http://localhost:4000",
    };
    expect(await findRunning(writeState(state))).toEqual(state);
  });

  it("ignores a state file left by a crash", async () => {
    // The pid now belongs to another process, and so does the port.
    const apiUrl = await backend("something else");
    expect(
      await findRunning(writeState({ pid: process.pid, apiUrl }))
    ).toBeNull();
  });
});
