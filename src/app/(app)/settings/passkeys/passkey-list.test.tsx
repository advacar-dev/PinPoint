import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "~/components/ui/tooltip";

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  supported: vi.fn(),
  promptToAdd: vi.fn(),
  promptToUse: vi.fn(),
  startAdd: vi.fn(),
  finishAdd: vi.fn(),
  startPrompt: vi.fn(),
  confirmPasskey: vi.fn(),
  confirmCode: vi.fn(),
  sendCode: vi.fn(),
  rename: vi.fn(),
  remove: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));
vi.mock("~/lib/auth/passkey-browser", () => ({
  browserSupportsPasskeys: mocks.supported,
  promptToAddPasskey: mocks.promptToAdd,
  promptToUsePasskey: mocks.promptToUse,
}));
vi.mock("~/app/(auth)/passkey-actions", () => ({
  startAddPasskeyAction: mocks.startAdd,
  finishAddPasskeyAction: mocks.finishAdd,
  startPasskeyPromptAction: mocks.startPrompt,
  confirmWithPasskeyAction: mocks.confirmPasskey,
  confirmWithCodeAction: mocks.confirmCode,
  sendConfirmationCodeAction: mocks.sendCode,
  renamePasskeyAction: mocks.rename,
  removePasskeyAction: mocks.remove,
}));

import { PasskeyList, type PasskeyListEntry } from "./passkey-list";

const LAPTOP: PasskeyListEntry = {
  id: "passkey-1",
  name: "MacBook Pro",
  added: "Jan 3, 2027",
  lastUsed: "today",
};
const done = { ok: true, value: undefined };
const started = { ok: true, value: { challengeId: "c", options: {} } };
const prompted = { ok: true, credential: { id: "cred" } };

function renderList(
  passkeys: PasskeyListEntry[] | null,
  inAppBrowser = false
): void {
  render(
    <TooltipProvider>
      <PasskeyList
        passkeys={passkeys}
        email="you@example.com"
        inAppBrowser={inAppBrowser}
      />
    </TooltipProvider>
  );
}

const button = (name: string): HTMLElement =>
  screen.getByRole("button", { name });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.supported.mockReturnValue(true);
  mocks.startAdd.mockResolvedValue(started);
  mocks.startPrompt.mockResolvedValue(started);
  mocks.promptToAdd.mockResolvedValue(prompted);
  mocks.promptToUse.mockResolvedValue(prompted);
  for (const action of [
    mocks.finishAdd,
    mocks.confirmPasskey,
    mocks.confirmCode,
    mocks.sendCode,
    mocks.rename,
    mocks.remove,
  ]) {
    action.mockResolvedValue(done);
  }
});

describe("PasskeyList", () => {
  it("shows when each was added and last used", () => {
    renderList([LAPTOP, { ...LAPTOP, id: "2", name: "Key", lastUsed: null }]);
    expect(
      screen.getByText("Added Jan 3, 2027 · Last used today")
    ).toBeInTheDocument();
    expect(
      screen.getByText("Added Jan 3, 2027 · Never used")
    ).toBeInTheDocument();
  });

  it("says why one can't be added, and still lists them", () => {
    mocks.supported.mockReturnValue(false);
    renderList([LAPTOP]);
    expect(screen.getByText("Unavailable in this browser")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add passkey" })
    ).not.toBeInTheDocument();
    expect(button("Remove MacBook Pro")).toBeInTheDocument();
  });

  it("adds one without asking again after a recent confirmation", async () => {
    renderList([]);
    await userEvent.click(button("Add passkey"));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
    expect(mocks.finishAdd).toHaveBeenCalledWith({
      challengeId: "c",
      credential: prompted.credential,
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("asks for a code first, then carries on adding", async () => {
    mocks.startAdd.mockResolvedValueOnce({
      ok: false,
      code: "CONFIRM_FIRST",
      message: "",
    });
    mocks.confirmCode.mockResolvedValueOnce({
      ok: false,
      code: "AUTH",
      message: "That code is wrong or has expired.",
    });
    renderList([]);
    await userEvent.click(button("Add passkey"));

    const dialog = await screen.findByRole("dialog", {
      name: "Confirm It's You",
    });
    // Nobody can use a passkey they don't have.
    expect(
      within(dialog).queryByRole("button", { name: "Use your passkey" })
    ).not.toBeInTheDocument();
    await userEvent.click(button("Email me a code"));

    const code = await screen.findByRole("textbox", { name: /^Code/ });
    expect(screen.getByText("Sent to you@example.com")).toBeInTheDocument();
    expect(code).toHaveFocus();
    await userEvent.type(code, "111111");
    await userEvent.click(button("Continue"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That code is wrong or has expired."
    );
    expect(mocks.finishAdd).not.toHaveBeenCalled();

    await userEvent.clear(code);
    await userEvent.type(code, "482913{Enter}");
    await waitFor(() => expect(mocks.finishAdd).toHaveBeenCalledOnce());
    expect(mocks.confirmCode).toHaveBeenLastCalledWith({ code: "482913" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );
  });

  it("offers a passkey first to someone who has one", async () => {
    mocks.startAdd.mockResolvedValueOnce({
      ok: false,
      code: "CONFIRM_FIRST",
      message: "",
    });
    renderList([LAPTOP]);
    await userEvent.click(button("Add passkey"));
    await userEvent.click(
      await screen.findByRole("button", { name: "Use your passkey" })
    );
    await waitFor(() => expect(mocks.finishAdd).toHaveBeenCalledOnce());
    expect(mocks.sendCode).not.toHaveBeenCalled();
  });

  it("says so when the device already has one, and adds nothing", async () => {
    mocks.promptToAdd.mockResolvedValue({ ok: false, reason: "exists" });
    renderList([LAPTOP]);
    await userEvent.click(button("Add passkey"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This device already has a passkey for your account."
    );
    expect(mocks.finishAdd).not.toHaveBeenCalled();
  });

  it("renames one", async () => {
    renderList([LAPTOP]);
    await userEvent.click(button("Rename MacBook Pro"));
    const name = await screen.findByRole("textbox", { name: /^Name/ });
    expect(name).toHaveValue("MacBook Pro");
    await userEvent.clear(name);
    await userEvent.type(name, "Work laptop{Enter}");
    await waitFor(() =>
      expect(mocks.rename).toHaveBeenCalledWith({
        passkeyId: "passkey-1",
        name: "Work laptop",
      })
    );
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
  });

  it("removes one only after confirming, and keeps the dialog on a failure", async () => {
    mocks.remove.mockResolvedValueOnce({
      ok: false,
      code: "SERVER",
      message: "The passkey could not be removed.",
    });
    renderList([LAPTOP]);
    await userEvent.click(button("Remove MacBook Pro"));
    expect(mocks.remove).not.toHaveBeenCalled();
    await userEvent.click(button("Remove passkey"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The passkey could not be removed."
    );
    expect(mocks.refresh).not.toHaveBeenCalled();
    await userEvent.click(button("Remove passkey"));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
  });
});
