// @vitest-environment jsdom
import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ResendInviteButton } from "./resend-invite-button";

const mockResendInvite = vi.fn();
vi.mock("~/app/(app)/admin/users/actions", () => ({
  resendInvite: (userId: string) => mockResendInvite(userId),
}));

const mockToastSuccess = vi.fn();
const mockToastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
    error: (...args: unknown[]) => mockToastError(...args),
  },
}));

describe("ResendInviteButton", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows a success toast when the invitation is resent", async () => {
    mockResendInvite.mockResolvedValueOnce({
      ok: true,
      value: { userId: "inv-1" },
    });
    const user = userEvent.setup();
    render(<ResendInviteButton userId="inv-1" userName="Chip S" />);

    await user.click(
      screen.getByRole("button", { name: "Resend invite to Chip S" })
    );

    await waitFor(() => {
      expect(mockToastSuccess).toHaveBeenCalledWith(
        "Invitation resent successfully"
      );
    });
    expect(mockResendInvite).toHaveBeenCalledWith("inv-1");
  });

  it("shows a readable error toast for a returned error code", async () => {
    mockResendInvite.mockResolvedValueOnce({
      ok: false,
      code: "EMAIL_FAILED",
      message: "Failed to send invitation email.",
    });
    const user = userEvent.setup();
    render(<ResendInviteButton userId="inv-1" userName="Chip S" />);

    await user.click(
      screen.getByRole("button", { name: "Resend invite to Chip S" })
    );

    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalledWith(
        "The invitation email could not be sent. Try again."
      );
    });
    expect(mockToastSuccess).not.toHaveBeenCalled();
  });
});
