import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("~/app/(auth)/oauth-actions", () => ({
  signInWithProviderAction: vi.fn(),
}));

import { OAuthButtonList } from "./oauth-button-list";

describe("OAuthButtonList", () => {
  beforeEach(() => {
    vi.stubEnv("GOOGLE_CLIENT_ID", "");
    vi.stubEnv("DISCORD_CLIENT_ID", "");
    vi.stubEnv("DISCORD_CLIENT_SECRET", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("renders nothing when no providers are configured", () => {
    const { container } = render(<OAuthButtonList inAppBrowser={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders Continue with Discord when Discord env vars are set", () => {
    vi.stubEnv("DISCORD_CLIENT_ID", "abc");
    vi.stubEnv("DISCORD_CLIENT_SECRET", "def");
    render(<OAuthButtonList inAppBrowser={false} />);
    expect(
      screen.getByRole("button", { name: /continue with discord/i })
    ).toBeInTheDocument();
  });

  it("explains why Google is missing in another app's browser", () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", "abc");
    vi.stubEnv("DISCORD_CLIENT_ID", "abc");
    vi.stubEnv("DISCORD_CLIENT_SECRET", "def");
    render(<OAuthButtonList inAppBrowser />);
    expect(
      screen.queryByRole("button", { name: /continue with google/i })
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/google sign-in is unavailable in this app's browser/i)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /continue with discord/i })
    ).toBeInTheDocument();
  });
});
