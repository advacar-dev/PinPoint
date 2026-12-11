import type * as React from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ownerMachinesHref } from "~/lib/machines/links";
import type { UserViewRow } from "~/lib/types";
import { UserRowActions, UserRowActionsProvider } from "./UserRowActions";

const {
  updateUserRole,
  resendInvite,
  removeInvitedUser,
  setOrganizationAccount,
  toast,
} = vi.hoisted(() => ({
  updateUserRole: vi.fn(),
  resendInvite: vi.fn(),
  removeInvitedUser: vi.fn(),
  setOrganizationAccount: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("~/app/(app)/admin/users/actions", () => ({
  updateUserRole,
  resendInvite,
  removeInvitedUser,
  setOrganizationAccount,
}));
vi.mock("sonner", () => ({ toast }));

function person(overrides: Partial<UserViewRow> = {}): UserViewRow {
  return {
    id: "user-2",
    firstName: "Sam",
    lastName: "Lee",
    name: "Sam Lee",
    email: "sam@example.com",
    role: "member",
    status: "active",
    avatarUrl: null,
    inviteSentAt: null,
    machineCount: 2,
    lastSignInAt: null,
    joinedAt: new Date("2025-01-01T00:00:00Z"),
    isOrganizationAccount: false,
    ...overrides,
  };
}

function renderActions(ui: React.ReactElement): void {
  render(ui, { wrapper: UserRowActionsProvider });
}

async function openMenu(name = "Sam Lee actions"): Promise<HTMLElement> {
  await userEvent.click(screen.getByRole("button", { name }));
  return screen.findByRole("menu");
}

/** A person's ⋯ menu on the Users list (users-list §4). */
describe("UserRowActions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("offers an Active person's actions, titled with their name, with the current role checked (§4.1)", async () => {
    renderActions(<UserRowActions row={person()} isViewer={false} />);
    const menu = await openMenu();
    expect(menu.firstElementChild).toHaveTextContent("Sam Lee");
    expect(menu.firstElementChild).toHaveTextContent(person().email);
    expect(
      within(menu).getByRole("menuitem", { name: "View profile" })
    ).toHaveAttribute("href", "/u/user-2");
    expect(
      within(menu).getByRole("menuitem", { name: "View owned machines" })
    ).toHaveAttribute("href", ownerMachinesHref("user-2"));
    expect(
      within(menu).getByRole("menuitemradio", { name: "Member" })
    ).toHaveAttribute("aria-checked", "true");
    expect(
      within(menu).queryByRole("menuitem", { name: "Remove invitation" })
    ).not.toBeInTheDocument();
  });

  it("leaves out View owned machines for someone who owns none (§4.1)", async () => {
    renderActions(
      <UserRowActions row={person({ machineCount: 0 })} isViewer={false} />
    );
    const menu = await openMenu();
    expect(
      within(menu).queryByRole("menuitem", { name: "View owned machines" })
    ).not.toBeInTheDocument();
  });

  it("changes to a non-admin role at once and confirms it (§4.3)", async () => {
    updateUserRole.mockResolvedValue({
      ok: true,
      value: { userId: "user-2", role: "technician" },
    });
    renderActions(<UserRowActions row={person()} isViewer={false} />);
    const menu = await openMenu();
    await userEvent.click(
      within(menu).getByRole("menuitemradio", { name: "Technician" })
    );
    await waitFor(() =>
      expect(updateUserRole).toHaveBeenCalledWith(
        "user-2",
        "technician",
        "active"
      )
    );
    expect(toast.success).toHaveBeenCalledWith("Sam Lee is now Technician");
  });

  it("asks before making someone an admin, and does nothing when cancelled (§4.3)", async () => {
    updateUserRole.mockResolvedValue({
      ok: true,
      value: { userId: "user-2", role: "admin" },
    });
    renderActions(<UserRowActions row={person()} isViewer={false} />);
    await userEvent.click(
      within(await openMenu()).getByRole("menuitemradio", { name: "Admin" })
    );
    const dialog = await screen.findByRole("alertdialog", {
      name: "Make Sam Lee an admin?",
    });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Cancel" })
    );
    expect(updateUserRole).not.toHaveBeenCalled();

    await userEvent.click(
      within(await openMenu()).getByRole("menuitemradio", { name: "Admin" })
    );
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Make admin",
      })
    );
    await waitFor(() =>
      expect(updateUserRole).toHaveBeenCalledWith("user-2", "admin", "active")
    );
  });

  it("disables every other role on the Viewer's own line, giving the reason once (§4.4)", async () => {
    renderActions(<UserRowActions row={person({ role: "admin" })} isViewer />);
    const menu = await openMenu();
    expect(within(menu).getAllByText("You can't demote yourself")).toHaveLength(
      1
    );
    const member = within(menu).getByRole("menuitemradio", { name: /Member/ });
    expect(member).toHaveAttribute("data-disabled");
    expect(member).toHaveAccessibleDescription("You can't demote yourself");
    await userEvent.click(member);
    expect(updateUserRole).not.toHaveBeenCalled();
  });

  it("shows a readable error when the role change fails", async () => {
    updateUserRole.mockResolvedValue({
      ok: false,
      code: "SERVER",
      message: "boom",
    });
    renderActions(<UserRowActions row={person()} isViewer={false} />);
    await userEvent.click(
      within(await openMenu()).getByRole("menuitemradio", { name: "Guest" })
    );
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "The role could not be changed. Try again."
      )
    );
  });

  describe("Organization account (§4.6)", () => {
    it("marks an unmarked person and confirms it", async () => {
      setOrganizationAccount.mockResolvedValue({
        ok: true,
        value: { userId: "user-2", isOrganizationAccount: true },
      });
      renderActions(<UserRowActions row={person()} isViewer={false} />);
      const item = within(await openMenu()).getByRole("menuitemcheckbox", {
        name: "Organization account",
      });
      expect(item).toHaveAttribute("aria-checked", "false");
      await userEvent.click(item);
      await waitFor(() =>
        expect(setOrganizationAccount).toHaveBeenCalledWith(
          "user-2",
          "active",
          true
        )
      );
      expect(toast.success).toHaveBeenCalledWith(
        "Sam Lee is now the Organization account"
      );
    });

    it("unmarks the Organization account, Invited included", async () => {
      setOrganizationAccount.mockResolvedValue({
        ok: true,
        value: { userId: "user-2", isOrganizationAccount: false },
      });
      const row = person({
        status: "invited",
        joinedAt: null,
        isOrganizationAccount: true,
      });
      renderActions(<UserRowActions row={row} isViewer={false} />);
      const item = within(await openMenu()).getByRole("menuitemcheckbox", {
        name: "Organization account",
      });
      expect(item).toHaveAttribute("aria-checked", "true");
      await userEvent.click(item);
      await waitFor(() =>
        expect(setOrganizationAccount).toHaveBeenCalledWith(
          "user-2",
          "invited",
          false
        )
      );
      expect(toast.success).toHaveBeenCalledWith(
        "Sam Lee is no longer the Organization account"
      );
    });

    it("reports a failure", async () => {
      setOrganizationAccount.mockResolvedValue({
        ok: false,
        code: "SERVER",
        message: "boom",
      });
      renderActions(<UserRowActions row={person()} isViewer={false} />);
      await userEvent.click(
        within(await openMenu()).getByRole("menuitemcheckbox", {
          name: "Organization account",
        })
      );
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          "The Organization account could not be changed. Try again."
        )
      );
    });
  });

  describe("an Invited person (§4.2)", () => {
    const invited = person({
      status: "invited",
      joinedAt: null,
      inviteSentAt: new Date("2026-11-28T00:00:00Z"),
    });

    it("changes an invitation's role as an invited user", async () => {
      updateUserRole.mockResolvedValue({
        ok: true,
        value: { userId: "user-2", role: "guest" },
      });
      renderActions(<UserRowActions row={invited} isViewer={false} />);
      await userEvent.click(
        within(await openMenu()).getByRole("menuitemradio", { name: "Guest" })
      );
      await waitFor(() =>
        expect(updateUserRole).toHaveBeenCalledWith(
          "user-2",
          "guest",
          "invited"
        )
      );
    });

    it("resends the invite", async () => {
      resendInvite.mockResolvedValue({ ok: true, value: { userId: "user-2" } });
      renderActions(<UserRowActions row={invited} isViewer={false} />);
      await userEvent.click(
        within(await openMenu()).getByRole("menuitem", {
          name: "Resend invite",
        })
      );
      await waitFor(() => expect(resendInvite).toHaveBeenCalledWith("user-2"));
      expect(toast.success).toHaveBeenCalledWith("Invite resent to Sam Lee");
    });

    it("removes the invitation only after confirmation, and reports a failure", async () => {
      removeInvitedUser.mockResolvedValue({
        ok: false,
        code: "NOT_FOUND",
        message: "gone",
      });
      renderActions(<UserRowActions row={invited} isViewer={false} />);
      await userEvent.click(
        within(await openMenu()).getByRole("menuitem", {
          name: "Remove invitation",
        })
      );
      const dialog = await screen.findByRole("alertdialog", {
        name: "Remove invitation?",
      });
      expect(removeInvitedUser).not.toHaveBeenCalled();
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Remove invitation" })
      );
      await waitFor(() =>
        expect(removeInvitedUser).toHaveBeenCalledWith("user-2")
      );
      expect(toast.error).toHaveBeenCalledWith(
        "This invitation no longer exists. Refresh the page."
      );
    });
  });
});
