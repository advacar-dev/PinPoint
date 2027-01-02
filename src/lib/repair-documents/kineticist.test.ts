import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchDocumentLink,
  fetchRepairDocuments,
  kineticistApiKey,
} from "./kineticist";

const API = "https://www.kineticist.com/api/v1";

const PRO = { id: "trm_pro", opdb_id: "GweeP-MW95j", remake_game_id: null };
const PREMIUM = {
  id: "trm_prem",
  opdb_id: "GweeP-Ml9pZ-ARZoY",
  remake_game_id: null,
};
const REMAKE = { id: "trm_re", opdb_id: "GweeP-Mremk", remake_game_id: "gm_2" };
const NO_OPDB = { id: "trm_none", opdb_id: null, remake_game_id: null };

const file = (id: string, over: Record<string, unknown> = {}): unknown => ({
  id,
  name: `File ${id}`,
  file_type: "manual",
  format: "PDF",
  size_bytes: 1000,
  machines: [],
  ...over,
});
const files = (data: unknown[], hasMore = false): unknown => ({
  data,
  pagination: { has_more: hasMore },
});
const game = (...editions: unknown[]): unknown => ({ data: { editions } });
const json = (body: unknown, init?: ResponseInit): Response =>
  new Response(JSON.stringify(body), init);

const fetchMock = vi.fn<(url: string, init: RequestInit) => Response>();

/** Answers each request with the matching path's next response. */
function serve(routes: Record<string, (() => Response)[]>): void {
  fetchMock.mockImplementation((url) => {
    const next = routes[url.replace(API, "")]?.shift();
    if (!next) throw new Error(`Unexpected request: ${url}`);
    return next();
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) =>
    Promise.resolve(fetchMock(url, init))
  );
});

afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("fetchRepairDocuments", () => {
  const FILES = "/games/GweeP-MW95j/files?limit=100&offset=0";
  const GAME = "/games/GweeP-MW95j";

  async function refresh(ids = ["GweeP-MW95j"]): Promise<unknown> {
    vi.useFakeTimers();
    const result = fetchRepairDocuments("key", ids).catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    return result;
  }

  it("lists each document under the models it covers, and no ROMs (spec 2.6, 2.7)", async () => {
    serve({
      [FILES]: [
        () =>
          json(
            files([
              file("premium", { machines: [{ id: "trm_prem" }] }),
              file("whole-game"),
              file("remake", { machines: [{ id: "trm_re" }] }),
              file("rom", { file_type: "rom" }),
              file("unmatched", { machines: [{ id: "trm_none" }] }),
              file("no-machines-field", { machines: undefined }),
            ])
          ),
      ],
      [GAME]: [() => json(game(PRO, PREMIUM, REMAKE, NO_OPDB))],
    });
    const rows = await refresh();
    expect(
      (rows as { fileId: string; opdbId: string }[]).map((r) => [
        r.fileId,
        r.opdbId,
      ])
    ).toEqual([
      ["premium", "GweeP-Ml9pZ-ARZoY"],
      ["whole-game", "GweeP-MW95j"],
      ["whole-game", "GweeP-Ml9pZ-ARZoY"],
      ["remake", "GweeP-Mremk"],
    ]);
  });

  it("reads every page", async () => {
    serve({
      [FILES]: [() => json(files([file("a"), file("b")], true))],
      "/games/GweeP-MW95j/files?limit=100&offset=2": [
        () => json(files([file("c")])),
      ],
      [GAME]: [() => json(game(PRO))],
    });
    expect(await refresh()).toMatchObject([
      { fileId: "a" },
      { fileId: "b" },
      { fileId: "c" },
    ]);
  });

  it("treats a game Kineticist doesn't have as having no documents", async () => {
    serve({ [FILES]: [() => json({}, { status: 404 })] });
    expect(await refresh()).toEqual([]);
  });

  it("tries once more after a server error", async () => {
    serve({
      [FILES]: [
        () => json({}, { status: 503 }),
        () => json(files([file("a")])),
      ],
      [GAME]: [() => json(game(PRO))],
    });
    expect(await refresh()).toMatchObject([{ fileId: "a" }]);
  });

  // Spec 2.4: a refresh that can't be read in full must not return a part.
  it.each([
    ["repeated server errors", () => json({}, { status: 503 }), /HTTP 503/],
    ["a refused key", () => json({}, { status: 401 }), /HTTP 401/],
    ["the rate limit", () => json({}, { status: 429 }), /rate limit/],
    ["an unexpected body", () => json({ data: null }), /expected form/],
  ])("throws on %s", async (_name, response, message) => {
    serve({
      [FILES]: [() => json(files([file("a")]))],
      [GAME]: [() => json(game(PRO))],
      "/games/G5Dz7-M1/files?limit=100&offset=0": [response, response],
    });
    const error = await refresh(["GweeP-MW95j", "G5Dz7-M1"]);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toMatch(message);
  });
});

describe("fetchDocumentLink", () => {
  const PATH = "/games/GweeP-MW95j/files/fil_1";
  const open = (): ReturnType<typeof fetchDocumentLink> =>
    fetchDocumentLink("GweeP-MW95j", "fil_1");

  beforeEach(() => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("KINETICIST_API_KEY", "secret");
  });

  it("returns Kineticist's link, asking with the key", async () => {
    serve({
      [PATH]: [() => json({ data: { download_url: "https://f.test/a.pdf" } })],
    });
    expect(await open()).toEqual({ ok: true, url: "https://f.test/a.pdf" });
    expect(
      new Headers(fetchMock.mock.calls[0]?.[1].headers).get("Authorization")
    ).toBe("Bearer secret");
  });

  it.each([
    ["the limit is reached", () => json({}, { status: 429 }), "limit"],
    ["Kineticist is down", () => json({}, { status: 503 }), "failed"],
    ["there is no link", () => json({ data: {} }), "failed"],
    ["the body isn't JSON", () => new Response("<html>"), "failed"],
    [
      "the link isn't https",
      () => json({ data: { download_url: "javascript:alert(1)" } }),
      "failed",
    ],
  ])("says why when %s", async (_name, response, reason) => {
    // Twice: a rate-limited request is tried once more.
    serve({ [PATH]: [response, response] });
    expect(await open()).toEqual({ ok: false, reason });
  });

  it("never calls Kineticist outside production", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(kineticistApiKey()).toBeNull();
    expect(await open()).toEqual({ ok: false, reason: "failed" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
