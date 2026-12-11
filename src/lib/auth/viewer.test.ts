import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthApiError, AuthSessionMissingError } from "@supabase/supabase-js";

const { getUserMock, captureExceptionMock, findProfileMock } = vi.hoisted(
  () => ({
    getUserMock: vi.fn(),
    captureExceptionMock: vi.fn(),
    findProfileMock: vi.fn(),
  })
);

vi.mock("~/lib/supabase/server", () => ({
  createClient: () => Promise.resolve({ auth: { getUser: getUserMock } }),
}));

vi.mock("~/server/db", () => ({
  db: { query: { userProfiles: { findFirst: findProfileMock } } },
}));

vi.mock("@sentry/nextjs", () => ({ captureException: captureExceptionMock }));

vi.mock("~/lib/logger", () => ({
  log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { getViewer } from "~/lib/auth/viewer";
import { DbResponseIntegrityError } from "~/server/db/response-integrity";

const signedOut = { userId: undefined, role: null, profile: null };

describe("getViewer", () => {
  beforeEach(() => {
    getUserMock.mockReset();
    captureExceptionMock.mockReset();
    findProfileMock.mockReset();
  });

  it("reports a failed token validation and renders as signed out", async () => {
    const error = new AuthApiError("invalid JWT", 403, "bad_jwt");
    getUserMock.mockResolvedValue({ data: { user: null }, error });

    await expect(getViewer()).resolves.toEqual(signedOut);

    expect(captureExceptionMock).toHaveBeenCalledTimes(1);
    expect(captureExceptionMock).toHaveBeenCalledWith(error, {
      tags: { best_effort: "true", alert_tier: "best_effort" },
      contexts: {
        pinpoint: { action: "viewer.auth.getUser", bestEffort: true },
      },
    });
  });

  it("does not report the normal no-session response", async () => {
    getUserMock.mockResolvedValue({
      data: { user: null },
      error: new AuthSessionMissingError(),
    });

    await expect(getViewer()).resolves.toEqual(signedOut);

    expect(captureExceptionMock).not.toHaveBeenCalled();
  });

  it("strips id from ViewerProfile when the profile row matches the auth user", async () => {
    getUserMock.mockResolvedValue({
      data: { user: { id: "user-a" } },
      error: null,
    });
    findProfileMock.mockResolvedValue({
      id: "user-a",
      name: "Alice",
      role: "member",
      mobileReportMode: "quick",
      desktopReportMode: "detailed",
    });

    const viewer = await getViewer();
    expect(viewer).toEqual({
      userId: "user-a",
      role: "member",
      profile: {
        name: "Alice",
        role: "member",
        mobileReportMode: "quick",
        desktopReportMode: "detailed",
      },
    });
    expect(viewer.profile && "id" in viewer.profile).toBe(false);
  });

  it("fails closed with DbResponseIntegrityError when another user's profile row is returned", async () => {
    getUserMock.mockResolvedValue({
      data: { user: { id: "guest-user-id" } },
      error: null,
    });
    findProfileMock.mockResolvedValue({
      id: "admin-user-id",
      name: "Admin",
      role: "admin",
      mobileReportMode: "quick",
      desktopReportMode: "detailed",
    });

    await expect(getViewer()).rejects.toThrow(DbResponseIntegrityError);
  });
});
