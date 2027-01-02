import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as NextServerModule from "next/server";
import type * as UrlModule from "~/lib/url";

const mocks = vi.hoisted(() => ({
  after: vi.fn<(task: () => Promise<void>) => void>(),
  exchangeCodeForSession: vi.fn(),
  getUser: vi.fn(),
  getUserIdentities: vi.fn(),
  claimOnboarding: vi.fn(),
  sendWelcome: vi.fn(),
  reportError: vi.fn(),
}));

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof NextServerModule>();
  return { ...actual, after: mocks.after };
});

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      exchangeCodeForSession: mocks.exchangeCodeForSession,
      getUser: mocks.getUser,
      getUserIdentities: mocks.getUserIdentities,
    },
  }),
}));

vi.mock("~/lib/supabase/env", () => ({
  getSupabaseEnv: () => ({
    url: "http://supabase.test",
    publishableKey: "key",
  }),
}));

vi.mock("~/lib/url", async (importOriginal) => ({
  ...(await importOriginal<typeof UrlModule>()),
  getSiteUrl: () => "http://localhost:3000",
}));

vi.mock("~/lib/discord/onboarding", () => ({
  syncDiscordIdentityAndClaimOnboarding: mocks.claimOnboarding,
  sendDiscordWelcome: mocks.sendWelcome,
}));

vi.mock("~/lib/observability/report-error", () => ({
  reportError: mocks.reportError,
}));

const { NextRequest } = await import("next/server");
const { GET } = await import("./route");

describe("Discord auth callback onboarding", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.exchangeCodeForSession.mockResolvedValue({ error: null });
    mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    mocks.getUserIdentities.mockResolvedValue({
      data: {
        identities: [
          {
            provider: "discord",
            identity_data: { provider_id: "discord-1" },
          },
        ],
      },
      error: null,
    });
    mocks.claimOnboarding.mockResolvedValue(true);
    mocks.sendWelcome.mockResolvedValue(undefined);
  });

  it("schedules a welcome only when first-link onboarding is claimed", async () => {
    await GET(
      new NextRequest("http://localhost:3000/auth/callback?code=oauth-code")
    );

    expect(mocks.claimOnboarding).toHaveBeenCalledWith("user-1", "discord-1");
    expect(mocks.after).toHaveBeenCalledOnce();
    const task = mocks.after.mock.calls[0]?.[0];
    await task?.();
    expect(mocks.sendWelcome).toHaveBeenCalledWith("discord-1");

    vi.clearAllMocks();
    mocks.exchangeCodeForSession.mockResolvedValue({ error: null });
    mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    mocks.getUserIdentities.mockResolvedValue({
      data: {
        identities: [
          {
            provider: "discord",
            identity_data: { provider_id: "discord-1" },
          },
        ],
      },
      error: null,
    });
    mocks.claimOnboarding.mockResolvedValue(false);

    await GET(
      new NextRequest("http://localhost:3000/auth/callback?code=oauth-code")
    );
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("reports a welcome failure without failing the successful callback", async () => {
    mocks.sendWelcome.mockRejectedValue(new Error("Discord unavailable"));
    const response = await GET(
      new NextRequest("http://localhost:3000/auth/callback?code=oauth-code")
    );
    expect(response.status).toBe(307);

    const task = mocks.after.mock.calls[0]?.[0];
    await expect(task?.()).resolves.toBeUndefined();
    expect(mocks.reportError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        action: "auth.callback.discordWelcome",
        bestEffort: true,
      })
    );
  });

  it("does not run Discord onboarding for a non-Discord callback", async () => {
    mocks.getUserIdentities.mockResolvedValue({
      data: {
        identities: [
          {
            provider: "google",
            identity_data: { provider_id: "google-1" },
          },
        ],
      },
      error: null,
    });

    const response = await GET(
      new NextRequest("http://localhost:3000/auth/callback?code=oauth-code")
    );

    expect(response.status).toBe(307);
    expect(mocks.claimOnboarding).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });
});

describe("auth callback after a provider refuses", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ["/", "error=access_denied", "/login?oauth_error=CANCELED"],
    [
      "/settings/accounts",
      "error=invalid_request&error_code=identity_already_exists",
      "/settings/accounts?oauth_error=ALREADY_LINKED",
    ],
    ["https://evil.test/", "error=server_error", "/login?oauth_error=SERVER"],
  ])("from %s with %s goes to %s", async (next, error, expected) => {
    const response = await GET(
      new NextRequest(
        `http://localhost:3000/auth/callback?next=${encodeURIComponent(next)}&${error}`
      )
    );

    expect(response.headers.get("location")).toBe(
      `http://localhost:3000${expected}`
    );
    expect(mocks.exchangeCodeForSession).not.toHaveBeenCalled();
  });
});

describe("passkey offer after signing in with a provider (accounts spec 5.4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.exchangeCodeForSession.mockResolvedValue({ error: null });
    mocks.getUser.mockResolvedValue({ data: { user: null } });
  });

  it.each([
    ["a device that can hold one", "", "available", "/add-passkey?next=%2F"],
    ["a device that answered", "", "answered", "/"],
    [
      "connecting a provider from the accounts page",
      "&next=/settings/accounts",
      "available",
      "/settings/accounts",
    ],
    [
      "someone about to choose a password",
      "&next=/choose-password",
      "available",
      "/auth/callback-loading?next=%2Fchoose-password",
    ],
  ])("%s", async (_case, query, answer, path) => {
    const response = await GET(
      new NextRequest(`http://localhost:3000/auth/callback?code=abc${query}`, {
        headers: { cookie: `passkeyOffer=${answer}` },
      })
    );
    expect(response.headers.get("location")).toBe(
      `http://localhost:3000${path}`
    );
  });
});
