import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type React from "react";
import { describe, expect, it, vi } from "vitest";
import { deleteCollectionAction } from "~/app/(app)/c/collections/actions";
import {
  PageExportProvider,
  RegisterPageExport,
  RegisterPagePrint,
  type PageExport,
} from "~/components/list-view";
import { printIssues, printSettingsSheets } from "~/lib/printables";
import { CollectionPageActions } from "./CollectionPageActions";

vi.mock("~/app/(app)/c/collections/actions", () => ({
  setCollectionSharingAction: vi.fn(),
  addCollectionCollaboratorAction: vi.fn(),
  removeCollectionCollaboratorAction: vi.fn(),
  updateCollectionAction: vi.fn(),
  deleteCollectionAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/c/c1",
}));

const share = {
  viewToken: null,
  ownerName: "Tim",
  editors: [],
  grantableMembers: [],
};
const edit = {
  currentName: "Back Room",
  currentDescription: null,
  allMachines: [],
  currentIds: [],
  canDelete: true,
};
const SHEETS = printSettingsSheets("m=AFM");

function actionNames(): (string | null)[] {
  return [...screen.getAllByRole("button")].map((button) =>
    button.getAttribute("aria-label")
  );
}

async function menuLabels(): Promise<(string | null)[]> {
  await userEvent.click(screen.getByRole("button", { name: "More" }));
  const menu = await screen.findByRole("menu");
  return within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
}

/** collections-and-tags 4.14–4.18 on a Collection's page. */
describe("CollectionPageActions", () => {
  it("shows the owner Share, Print…, and ⋯ holding editing and Delete last", async () => {
    render(
      <CollectionPageActions
        collectionId="c1"
        settingsSheets={SHEETS}
        share={share}
        edit={edit}
      />
    );
    expect(actionNames()).toEqual(["Share", "More"]);
    expect(screen.getByRole("link", { name: "Print…" })).toHaveAttribute(
      "href",
      SHEETS.href
    );
    expect(await menuLabels()).toEqual([
      "Edit collection…",
      "Delete collection",
    ]);
    expect(screen.getAllByRole("separator")).toHaveLength(1);
  });

  it("offers the Issues tab's list in Print… and its Export in ⋯ (4.16, 4.17)", async () => {
    const pageExport: PageExport = {
      exportCsv: vi.fn(),
      emptyMessage: "No issues to export.",
    };
    const issues = printIssues("/c/c1/issues", "");
    function WithExport({
      children,
    }: {
      children: React.ReactNode;
    }): React.JSX.Element {
      return (
        <PageExportProvider>
          <RegisterPageExport value={pageExport} />
          <RegisterPagePrint item={issues} />
          {children}
        </PageExportProvider>
      );
    }
    render(
      <CollectionPageActions
        collectionId="c1"
        settingsSheets={SHEETS}
        share={share}
        edit={edit}
      />,
      { wrapper: WithExport }
    );
    expect(await menuLabels()).toEqual([
      "Edit collection…",
      "Export to CSV",
      "Delete collection",
    ]);
    await userEvent.keyboard("{Escape}");
    await userEvent.click(
      await screen.findByRole("button", { name: "Print…" })
    );
    const offered = within(await screen.findByRole("menu")).getAllByRole(
      "menuitem"
    );
    expect(offered.map((item) => item.textContent)).toEqual([
      "Issues",
      "Settings sheets",
    ]);
    expect(offered[0]).toHaveAttribute("href", "/c/c1/issues/print");
  });

  it("shows an Editor no Share and no Delete", async () => {
    render(
      <CollectionPageActions
        collectionId="c1"
        settingsSheets={SHEETS}
        share={null}
        edit={{ ...edit, canDelete: false }}
      />
    );
    expect(actionNames()).toEqual(["More"]);
    expect(await menuLabels()).toEqual(["Edit collection…"]);
  });

  it("shows other viewers Print… alone, with no ⋯", () => {
    render(
      <CollectionPageActions
        collectionId="c1"
        settingsSheets={SHEETS}
        share={null}
        edit={null}
      />
    );
    expect(screen.getByRole("link", { name: "Print…" })).toHaveAttribute(
      "href",
      SHEETS.href
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("confirms Delete collection from ⋯ before deleting", async () => {
    vi.mocked(deleteCollectionAction).mockResolvedValue({ success: true });
    render(
      <CollectionPageActions
        collectionId="c1"
        settingsSheets={SHEETS}
        share={share}
        edit={edit}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Delete collection" })
    );
    const confirm = await screen.findByRole("alertdialog", {
      name: "Delete this collection?",
    });
    expect(deleteCollectionAction).not.toHaveBeenCalled();
    await userEvent.click(
      within(confirm).getByTestId("collection-delete-confirm")
    );
    await waitFor(() =>
      expect(deleteCollectionAction).toHaveBeenCalledWith({
        collectionId: "c1",
      })
    );
  });
});

/** Dialogs opened from state have no trigger, so focus returns by hand. */
describe("CollectionPageActions focus return", () => {
  it("returns focus to Share when the Share dialog closes", async () => {
    const user = userEvent.setup();
    render(
      <CollectionPageActions
        collectionId="c1"
        settingsSheets={SHEETS}
        share={share}
        edit={edit}
      />
    );
    const shareButton = screen.getByRole("button", { name: "Share" });
    shareButton.focus();
    await user.keyboard("{Enter}");
    expect(
      await screen.findByRole("dialog", { name: "Share collection" })
    ).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );
    expect(shareButton).toHaveFocus();
  });

  it("returns focus to ⋯ when a dialog opened from ⋯ closes", async () => {
    const user = userEvent.setup();
    render(
      <CollectionPageActions
        collectionId="c1"
        settingsSheets={SHEETS}
        share={share}
        edit={edit}
      />
    );
    const more = screen.getByRole("button", { name: "More" });
    more.focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("menu");
    await user.keyboard("{Enter}");
    expect(
      await screen.findByRole("dialog", { name: "Edit collection" })
    ).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );
    expect(more).toHaveFocus();
  });

  it("returns focus to ⋯ when the delete confirmation is kept", async () => {
    const user = userEvent.setup();
    render(
      <CollectionPageActions
        collectionId="c1"
        settingsSheets={SHEETS}
        share={share}
        edit={edit}
      />
    );
    const more = screen.getByRole("button", { name: "More" });
    await user.click(more);
    await user.click(
      await screen.findByRole("menuitem", { name: "Delete collection" })
    );
    const confirm = await screen.findByRole("alertdialog");
    await user.click(
      within(confirm).getByRole("button", { name: "Keep collection" })
    );
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
    );
    expect(more).toHaveFocus();
  });
});
