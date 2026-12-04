import * as React from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UnifiedUser, UserRole } from "~/lib/types";

const { getViewerMock, getUnifiedUsersMock, redirectMock } = vi.hoisted(() => ({
  getViewerMock: vi.fn(),
  getUnifiedUsersMock: vi.fn(),
  redirectMock: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));

vi.mock("next/navigation", () => ({
  redirect: redirectMock,
}));

vi.mock("~/lib/auth/viewer", () => ({
  getViewer: getViewerMock,
}));

vi.mock("~/lib/users/queries", () => ({
  getUnifiedUsers: getUnifiedUsersMock,
}));

vi.mock("./invite-user-button", () => ({
  InviteUserButton: () => <button type="button">Invite User</button>,
}));

vi.mock("./user-role-select", () => ({
  UserRoleSelect: ({
    userName,
    currentRole,
  }: {
    userName: string;
    currentRole: UserRole;
  }) => <span data-testid={`role-${userName}`}>{currentRole}</span>,
}));

vi.mock("./resend-invite-button", () => ({
  ResendInviteButton: () => <button type="button">Resend</button>,
}));

vi.mock("./remove-invited-user-button", () => ({
  RemoveInvitedUserButton: () => <button type="button">Remove</button>,
}));

vi.mock("~/components/people/PersonHoverCard", () => ({
  PersonHoverCard: ({ displayName }: { displayName: string }) => (
    <span>{displayName}</span>
  ),
}));

import AdminUsersPage from "./page";

const SAMPLE_USERS: UnifiedUser[] = [
  {
    id: "admin-id",
    name: "Ada Admin",
    lastName: "Admin",
    email: "ada@example.com",
    role: "admin",
    avatarUrl: null,
    status: "active",
    inviteSentAt: null,
    machineCount: 2,
  },
  {
    id: "invited-id",
    name: "Pending Guest",
    lastName: "Guest",
    email: "invited.guest@example.com",
    role: "member",
    avatarUrl: null,
    status: "invited",
    inviteSentAt: new Date("2026-10-01T12:00:00.000Z"),
    machineCount: 0,
  },
];

describe("AdminUsersPage", () => {
  beforeEach(() => {
    getViewerMock.mockReset();
    getUnifiedUsersMock.mockReset();
    redirectMock.mockClear();
    getViewerMock.mockResolvedValue({
      userId: "admin-id",
      role: "admin",
      profile: null,
    });
    getUnifiedUsersMock.mockResolvedValue(SAMPLE_USERS);
  });

  it("renders user list with emails for an admin", async () => {
    render(await AdminUsersPage());

    expect(getUnifiedUsersMock).toHaveBeenCalledWith({ includeEmails: true });
    expect(
      screen.getByRole("heading", { name: "User Management" })
    ).toBeInTheDocument();
    expect(screen.getByText("ada@example.com")).toBeInTheDocument();
    expect(screen.getByText("invited.guest@example.com")).toBeInTheDocument();
  });

  it.each<UserRole | null>(["guest", "member", "technician", null])(
    "denies %s viewers without calling getUnifiedUsers (PP-gun8n)",
    async (role) => {
      getViewerMock.mockResolvedValue({
        userId: "non-admin-id",
        role,
        profile: null,
      });

      render(await AdminUsersPage());

      expect(getUnifiedUsersMock).not.toHaveBeenCalled();
      expect(
        screen.getByRole("heading", { name: "Access Denied" })
      ).toBeInTheDocument();
      expect(screen.queryByText("ada@example.com")).not.toBeInTheDocument();
      expect(
        screen.queryByText("invited.guest@example.com")
      ).not.toBeInTheDocument();
    }
  );

  it("redirects unauthenticated viewers to login without calling getUnifiedUsers", async () => {
    getViewerMock.mockResolvedValue({
      userId: undefined,
      role: null,
      profile: null,
    });

    await expect(AdminUsersPage()).rejects.toThrow(
      "NEXT_REDIRECT:/login?next=%2Fadmin%2Fusers"
    );
    expect(redirectMock).toHaveBeenCalledWith("/login?next=%2Fadmin%2Fusers");
    expect(getUnifiedUsersMock).not.toHaveBeenCalled();
  });
});
