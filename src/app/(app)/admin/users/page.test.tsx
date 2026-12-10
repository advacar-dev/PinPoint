import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UserRole } from "~/lib/types";

const { getViewerMock, loadUserViewMock, loadSavedViewsMock, redirectMock } =
  vi.hoisted(() => ({
    getViewerMock: vi.fn(),
    loadUserViewMock: vi.fn(),
    loadSavedViewsMock: vi.fn(),
    redirectMock: vi.fn((url: string) => {
      throw new Error(`NEXT_REDIRECT:${url}`);
    }),
  }));

vi.mock("next/navigation", () => ({ redirect: redirectMock }));
vi.mock("~/lib/auth/viewer", () => ({ getViewer: getViewerMock }));
vi.mock("~/lib/users/view/queries", () => ({ loadUserView: loadUserViewMock }));
vi.mock("~/lib/users/view/saved-views", () => ({
  loadUserViewSavedViews: loadSavedViewsMock,
}));
vi.mock("~/components/users/view/UserView", () => ({
  UserView: () => <h1>Users</h1>,
}));

import AdminUsersPage from "./page";

function open(
  params: Record<string, string> = {}
): ReturnType<typeof AdminUsersPage> {
  return AdminUsersPage({ searchParams: Promise.resolve(params) });
}

/**
 * The page loads emails, so it checks admin access itself before loading
 * anything; the admin layout's check runs in parallel (PP-gun8n,
 * CORE-SEC-001, CORE-SEC-007).
 */
describe("AdminUsersPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getViewerMock.mockResolvedValue({ userId: "admin-id", role: "admin" });
    loadSavedViewsMock.mockResolvedValue({ savedViews: {}, redirectTo: null });
    loadUserViewMock.mockResolvedValue({});
  });

  it("loads User View for an admin, as the viewer", async () => {
    render(await open({ role: "admin" }));
    expect(screen.getByRole("heading", { name: "Users" })).toBeInTheDocument();
    expect(loadUserViewMock).toHaveBeenCalledWith(
      expect.objectContaining({ viewerId: "admin-id" })
    );
  });

  it("follows a Saved View redirect before loading the list", async () => {
    loadSavedViewsMock.mockResolvedValue({
      savedViews: {},
      redirectTo: "/admin/users?view=staff",
    });
    await expect(open()).rejects.toThrow(
      "NEXT_REDIRECT:/admin/users?view=staff"
    );
    expect(loadUserViewMock).not.toHaveBeenCalled();
  });

  it.each<UserRole | null>(["guest", "member", "technician", null])(
    "denies %s viewers without loading anyone",
    async (role) => {
      getViewerMock.mockResolvedValue({ userId: "non-admin-id", role });
      render(await open());
      expect(
        screen.getByRole("heading", { name: "Access Denied" })
      ).toBeInTheDocument();
      expect(loadSavedViewsMock).not.toHaveBeenCalled();
      expect(loadUserViewMock).not.toHaveBeenCalled();
    }
  );

  it("sends signed-out visitors to sign in without loading anyone", async () => {
    getViewerMock.mockResolvedValue({ userId: undefined, role: null });
    await expect(open()).rejects.toThrow(
      "NEXT_REDIRECT:/login?next=%2Fadmin%2Fusers"
    );
    expect(loadUserViewMock).not.toHaveBeenCalled();
  });
});
