import {
  AuthRetryableFetchError,
  AuthSessionMissingError,
} from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getUserMock, setSentryRequestUserMock } = vi.hoisted(() => ({
  getUserMock: vi.fn(),
  setSentryRequestUserMock: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ getAll: () => [], set: vi.fn() }),
}));
vi.mock("~/lib/supabase/env", () => ({
  getSupabaseEnv: () => ({
    url: "https://x.supabase.co",
    publishableKey: "publishable",
  }),
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { getUser: getUserMock } }),
}));
vi.mock("~/lib/observability/report-error", () => ({
  setSentryRequestUser: setSentryRequestUserMock,
}));

import { createClient } from "./server";

beforeEach(() => {
  getUserMock.mockReset();
  setSentryRequestUserMock.mockReset();
});

describe("createClient", () => {
  it("tags the request's Sentry events with the validated user id", async () => {
    const response = {
      data: { user: { id: "user-1", email: "member@example.com" } },
      error: null,
    };
    getUserMock.mockResolvedValue(response);

    const supabase = await createClient();
    const result = await supabase.auth.getUser();

    expect(result).toBe(response);
    expect(setSentryRequestUserMock).toHaveBeenCalledWith("user-1");
  });

  it("clears the Sentry user when the request is signed out", async () => {
    getUserMock.mockResolvedValue({ data: { user: null }, error: null });

    const supabase = await createClient();
    await supabase.auth.getUser();

    expect(setSentryRequestUserMock).toHaveBeenCalledWith(undefined);
  });

  it("clears the Sentry user on the normal no-session response", async () => {
    getUserMock.mockResolvedValue({
      data: { user: null },
      error: new AuthSessionMissingError(),
    });

    const supabase = await createClient();
    await supabase.auth.getUser();

    expect(setSentryRequestUserMock).toHaveBeenCalledWith(undefined);
  });

  it("keeps the Sentry user when the auth service fails", async () => {
    getUserMock.mockResolvedValue({
      data: { user: null },
      error: new AuthRetryableFetchError("fetch failed", 503),
    });

    const supabase = await createClient();
    await supabase.auth.getUser();

    expect(setSentryRequestUserMock).not.toHaveBeenCalled();
  });

  it("passes an explicit JWT through to Supabase", async () => {
    getUserMock.mockResolvedValue({ data: { user: null }, error: null });

    const supabase = await createClient();
    await supabase.auth.getUser("token");

    expect(getUserMock).toHaveBeenCalledWith("token");
  });
});
