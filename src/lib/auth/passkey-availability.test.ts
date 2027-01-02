import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/logger", () => ({ log: { warn: vi.fn() } }));

import { arePasskeysEnabled } from "./passkey-availability";

const fetchMock = vi.fn<typeof fetch>();

describe("arePasskeysEnabled", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://supabase.test");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "key");
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it.each([
    [{ passkeys_enabled: true }, true],
    [{ passkeys_enabled: false }, false],
    // An auth server from before passkeys.
    [{ external: {} }, false],
  ])("reads %j as %s", async (settings, enabled) => {
    fetchMock.mockResolvedValue(Response.json(settings));
    await expect(arePasskeysEnabled()).resolves.toBe(enabled);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "http://supabase.test/auth/v1/settings"
    );
  });

  it("hides passkeys when Supabase refuses or can't be reached", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ passkeys_enabled: true }, { status: 500 })
    );
    await expect(arePasskeysEnabled()).resolves.toBe(false);
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    await expect(arePasskeysEnabled()).resolves.toBe(false);
  });
});
