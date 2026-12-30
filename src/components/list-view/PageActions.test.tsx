import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Download, FolderPlus, MapPin, Plus, Share2 } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PAGE_ACTIONS_MENU_LABEL,
  PageActions,
  type PageAction,
  type PageMenuEntry,
} from "./PageActions";
import {
  printApronCards,
  printSettingsSheets,
  printStickers,
} from "~/lib/printables";

/**
 * jsdom lays nothing out, so the actions' row and their measured faces get
 * widths here: each labeled face is 100px, each icon 36px, and the row is
 * whatever the test gives it. With an 8px gap and the 16px tolerance, three
 * labeled buttons need 332px and three icons 140px.
 */
function stubLayout(rowWidth: number): void {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const measure = this.getAttribute("data-measure");
      const width =
        measure !== null
          ? measure.endsWith(":labeled")
            ? 100
            : 36
          : this.hasAttribute("data-page-actions")
            ? rowWidth
            : 0;
      return DOMRect.fromRect({ width, height: 36 });
    }
  );
}

function mockPhone(isPhone: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation(() => ({
      matches: isPhone,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
  );
}

const pinballMap: PageAction = {
  key: "pinball-map",
  label: "Pinball Map",
  icon: MapPin,
  href: "/m/pinball-map",
};
const addMachine: PageAction = {
  key: "add-machine",
  label: "Add Machine",
  icon: Plus,
  href: "/m/new",
  primary: true,
};
// An action that is itself a menu.
const share: PageAction = {
  key: "share-menu",
  label: "Share",
  icon: Share2,
  entries: [{ key: "link", label: "Link", href: "/link" }],
  foldedEntries: [{ key: "link", label: "Share link", href: "/link" }],
};
const exportEntry: PageMenuEntry = {
  key: "export",
  label: "Export to CSV",
  onSelect: vi.fn(),
};

function renderMachines(): void {
  render(
    <PageActions
      actions={[pinballMap, addMachine]}
      menu={[[exportEntry]]}
      foldSteps={[["pinball-map"]]}
    />
  );
}

async function openMenu(): Promise<HTMLElement> {
  await userEvent.click(screen.getByRole("button", { name: "More" }));
  return screen.findByRole("menu");
}

function menuLabels(menu: HTMLElement): (string | null)[] {
  return within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
}

describe("PageActions (list-views §3.7–§3.10, §8.11, §8.12)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("shows every action with its label, and ⋯ reads More, while they fit", () => {
    mockPhone(false);
    stubLayout(400);
    renderMachines();
    expect(screen.getByRole("link", { name: "Pinball Map" })).toHaveTextContent(
      "Pinball Map"
    );
    expect(screen.getByRole("link", { name: "Add Machine" })).toHaveTextContent(
      "Add Machine"
    );
    expect(screen.getByRole("button", { name: "More" })).toHaveTextContent(
      "More"
    );
    expect(PAGE_ACTIONS_MENU_LABEL).toBe("More");
  });

  it("outlines a labeled button and keeps the create action filled (design-bible §26.2)", () => {
    mockPhone(false);
    stubLayout(400);
    renderMachines();
    const map = screen.getByRole("link", { name: "Pinball Map" });
    expect(map).toHaveClass("border-outline", "bg-card");
    expect(map).not.toHaveAttribute("title");
    expect(screen.getByRole("link", { name: "Add Machine" })).toHaveClass(
      "bg-primary"
    );
    expect(screen.getByRole("button", { name: "More" })).toHaveClass(
      "border-outline"
    );
  });

  it("turns every action into an icon button that keeps its name", () => {
    mockPhone(false);
    stubLayout(200);
    renderMachines();
    const map = screen.getByRole("link", { name: "Pinball Map" });
    expect(map).toHaveTextContent("");
    expect(map).not.toHaveAttribute("title");
    const more = screen.getByRole("button", { name: "More" });
    expect(more).toHaveTextContent("");
    // Icon buttons are borderless; the create action stays filled.
    for (const button of [map, more]) {
      expect(button).toHaveClass("border-transparent", "bg-transparent");
      expect(button).not.toHaveClass("border-outline");
    }
    expect(screen.getByRole("link", { name: "Add Machine" })).toHaveClass(
      "bg-primary"
    );
  });

  it("gives an icon button a tooltip that reads its name (design-bible §26.2)", async () => {
    mockPhone(false);
    stubLayout(200);
    renderMachines();
    await userEvent.hover(screen.getByRole("link", { name: "Pinball Map" }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Pinball Map");
  });

  it("gives ⋯ as an icon a More tooltip, and still opens its menu", async () => {
    mockPhone(false);
    stubLayout(200);
    renderMachines();
    const more = screen.getByRole("button", { name: "More" });
    await userEvent.hover(more);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("More");
    await userEvent.click(more);
    const menu = await screen.findByRole("menu");
    expect(menuLabels(menu)).toEqual(["Export to CSV"]);
    expect(more).toHaveAttribute("data-state", "open");
  });

  it("never joins the tooltip to a button's description, and opens none when ⋯ hands focus back", async () => {
    mockPhone(false);
    stubLayout(200);
    renderMachines();
    const user = userEvent.setup();
    const map = screen.getByRole("link", { name: "Pinball Map" });
    await user.hover(map);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Pinball Map");
    expect(map).not.toHaveAttribute("aria-describedby");
    // jsdom sends no pointer moves after leaving, so close it by key.
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument()
    );

    const more = screen.getByRole("button", { name: "More" });
    more.focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("menu");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(more).toHaveFocus());
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    expect(more).not.toHaveAttribute("aria-describedby");
  });

  it("shows no tooltip for a labeled button", async () => {
    mockPhone(false);
    stubLayout(400);
    renderMachines();
    await userEvent.hover(screen.getByRole("link", { name: "Pinball Map" }));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("folds Pinball Map into ⋯ first, ahead of ⋯'s own entries", async () => {
    mockPhone(false);
    // Two icons need 96px with the tolerance, three need 140px.
    stubLayout(120);
    renderMachines();
    expect(
      screen.queryByRole("link", { name: "Pinball Map" })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Add Machine" })
    ).toBeInTheDocument();

    const menu = await openMenu();
    expect(menuLabels(menu)).toEqual(["Pinball Map", "Export to CSV"]);
  });

  it("folds Add Machine last, leaving a lone ⋯", async () => {
    mockPhone(false);
    // Even two icons need 96px with the tolerance.
    stubLayout(60);
    renderMachines();
    expect(
      screen.queryByRole("link", { name: "Add Machine" })
    ).not.toBeInTheDocument();

    const menu = await openMenu();
    expect(menuLabels(menu)).toEqual([
      "Add Machine",
      "Pinball Map",
      "Export to CSV",
    ]);
  });

  it("brings a folded menu's entries into ⋯ (list-views §3.9)", async () => {
    mockPhone(false);
    stubLayout(40);
    render(
      <PageActions actions={[share]} menu={[]} foldSteps={[["share-menu"]]} />
    );
    const menu = await openMenu();
    expect(menuLabels(menu)).toEqual(["Share link"]);
  });

  it("shows a running action's spinner and busy label on ⋯ once it folds in, and disables ⋯ (design-bible §26.2)", () => {
    mockPhone(false);
    stubLayout(40);
    const onSelect = vi.fn();
    render(
      <PageActions
        actions={[
          {
            key: "share",
            label: "Share",
            icon: Share2,
            busy: true,
            busyLabel: "Sharing…",
            onSelect,
          },
        ]}
        menu={[]}
        foldSteps={[["share"]]}
      />
    );
    const more = screen.getByRole("button", { name: "Sharing…" });
    expect(more).toBeDisabled();
    expect(more).toHaveAttribute("aria-busy", "true");
    expect(more.querySelector(".animate-spin")).not.toBeNull();
  });

  it("shows Exporting… on Export while the file builds, and disables it (design-bible §26.2)", () => {
    mockPhone(false);
    stubLayout(400);
    render(
      <PageActions
        actions={[]}
        menu={[
          [
            {
              ...exportEntry,
              icon: Download,
              buttonLabel: "Export",
              busy: true,
              busyLabel: "Exporting…",
            },
          ],
        ]}
        foldSteps={[]}
      />
    );
    const button = screen.getByRole("button", { name: "Exporting…" });
    expect(button).toHaveTextContent("Exporting…");
    expect(button).toBeDisabled();
    expect(button.querySelector(".animate-spin")).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Export" })
    ).not.toBeInTheDocument();
  });

  it("shows Exporting… on More while an Export inside it builds, and disables More", () => {
    mockPhone(false);
    stubLayout(400);
    render(
      <PageActions
        actions={[pinballMap]}
        menu={[[{ ...exportEntry, busy: true, busyLabel: "Exporting…" }]]}
        foldSteps={[["pinball-map"]]}
      />
    );
    const more = screen.getByRole("button", { name: "Exporting…" });
    expect(more).toHaveTextContent("Exporting…");
    expect(more).toBeDisabled();
    expect(more.querySelector(".animate-spin")).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "More" })
    ).not.toBeInTheDocument();
  });

  it("returns More to itself once the export finishes", () => {
    mockPhone(false);
    stubLayout(400);
    const { rerender } = render(
      <PageActions
        actions={[pinballMap]}
        menu={[[{ ...exportEntry, busy: true, busyLabel: "Exporting…" }]]}
        foldSteps={[["pinball-map"]]}
      />
    );
    rerender(
      <PageActions
        actions={[pinballMap]}
        menu={[[{ ...exportEntry, busy: false, busyLabel: "Exporting…" }]]}
        foldSteps={[["pinball-map"]]}
      />
    );
    expect(screen.getByRole("button", { name: "More" })).toBeEnabled();
  });

  it("shows no ⋯ while it holds nothing", () => {
    mockPhone(false);
    stubLayout(400);
    render(
      <PageActions actions={[share]} menu={[[]]} foldSteps={[["share-menu"]]} />
    );
    expect(screen.getByRole("button", { name: "Share" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "More" })
    ).not.toBeInTheDocument();
  });

  it("keeps a destructive section last", async () => {
    mockPhone(false);
    stubLayout(400);
    render(
      <PageActions
        actions={[]}
        menu={[
          [
            {
              key: "delete",
              label: "Delete tag",
              destructive: true,
              onSelect: vi.fn(),
            },
          ],
          [{ key: "rename", label: "Rename…", onSelect: vi.fn() }],
          [exportEntry],
        ]}
        foldSteps={[]}
      />
    );
    const menu = await openMenu();
    expect(menuLabels(menu)).toEqual([
      "Rename…",
      "Export to CSV",
      "Delete tag",
    ]);
  });

  it("runs an entry's action from the menu", async () => {
    mockPhone(false);
    stubLayout(400);
    const onSelect = vi.fn();
    render(
      <PageActions
        actions={[]}
        menu={[[{ key: "export", label: "Export to CSV", onSelect }]]}
        foldSteps={[]}
      />
    );
    const menu = await openMenu();
    await userEvent.click(
      within(menu).getByRole("menuitem", { name: "Export to CSV" })
    );
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  describe("a lone entry (list-views §3.7)", () => {
    const exportWithIcon: PageMenuEntry = {
      key: "export",
      label: "Export to CSV",
      icon: Download,
      buttonLabel: "Export",
      onSelect: vi.fn(),
    };
    const addType: PageMenuEntry = {
      key: "add-type",
      label: "Add tag type…",
      icon: FolderPlus,
      buttonLabel: "Add tag type",
      href: "/types",
    };
    const share: PageAction = {
      key: "share",
      label: "Share",
      icon: Share2,
      onSelect: vi.fn(),
    };

    it("shows ⋯'s only entry as its own button, with its button label", async () => {
      mockPhone(false);
      stubLayout(400);
      const onSelect = vi.fn();
      render(
        <PageActions
          actions={[]}
          menu={[[{ ...exportWithIcon, onSelect }]]}
          foldSteps={[]}
        />
      );
      const button = screen.getByRole("button", { name: "Export" });
      expect(button).toHaveTextContent("Export");
      expect(
        screen.queryByRole("button", { name: "More" })
      ).not.toBeInTheDocument();
      await userEvent.click(button);
      expect(onSelect).toHaveBeenCalledWith(button);
    });

    it("stays a button while the icons fit", () => {
      mockPhone(false);
      // Both as icons need 80px, with the tolerance 96px.
      stubLayout(100);
      render(
        <PageActions
          actions={[share]}
          menu={[[addType]]}
          foldSteps={[["share"]]}
        />
      );
      expect(screen.getByRole("button", { name: "Share" })).toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: "Add tag type" })
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "More" })
      ).not.toBeInTheDocument();
    });

    it("goes into ⋯ as itself only when space forces it", async () => {
      mockPhone(false);
      stubLayout(60);
      render(
        <PageActions
          actions={[share]}
          menu={[[addType]]}
          foldSteps={[["share"]]}
        />
      );
      expect(
        screen.queryByRole("link", { name: "Add tag type" })
      ).not.toBeInTheDocument();
      const menu = await openMenu();
      expect(menuLabels(menu)).toEqual(["Share", "Add tag type…"]);
      // Folded actions and ⋯'s own entries sit in separate sections.
      expect(within(menu).getAllByRole("separator")).toHaveLength(1);
    });

    it("reads its menu label in ⋯ once it folds", async () => {
      mockPhone(false);
      stubLayout(40);
      render(
        <PageActions actions={[]} menu={[[exportWithIcon]]} foldSteps={[]} />
      );
      expect(
        screen.queryByRole("button", { name: "Export" })
      ).not.toBeInTheDocument();
      const menu = await openMenu();
      expect(menuLabels(menu)).toEqual(["Export to CSV"]);
    });

    it("stays in ⋯ when it has no icon", async () => {
      mockPhone(false);
      stubLayout(400);
      render(
        <PageActions
          actions={[]}
          menu={[[{ ...addType, icon: undefined }]]}
          foldSteps={[]}
        />
      );
      const menu = await openMenu();
      expect(menuLabels(menu)).toEqual(["Add tag type…"]);
    });

    it("stays in ⋯ beside another entry", async () => {
      mockPhone(false);
      stubLayout(400);
      render(
        <PageActions
          actions={[share]}
          menu={[[exportWithIcon, addType]]}
          foldSteps={[["share"]]}
        />
      );
      const menu = await openMenu();
      expect(menuLabels(menu)).toEqual(["Export to CSV", "Add tag type…"]);
    });
  });

  it("opens ⋯ as a sheet on phones (list-views §3.10)", async () => {
    mockPhone(true);
    stubLayout(400);
    const onSelect = vi.fn();
    render(
      <PageActions
        actions={[pinballMap]}
        menu={[[{ key: "export", label: "Export to CSV", onSelect }]]}
        foldSteps={[["pinball-map"]]}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    const sheet = await screen.findByRole("dialog", { name: "More" });
    await userEvent.click(
      within(sheet).getByRole("button", { name: "Export to CSV" })
    );
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
  it("leaves focus where an entry sent it when the phone sheet closes", async () => {
    mockPhone(true);
    stubLayout(400);
    // A dialog the entry opens takes focus once the sheet has let go of it;
    // here, an input outside the sheet.
    const onSelect = vi.fn(() => {
      setTimeout(() => document.getElementById("elsewhere")?.focus(), 0);
    });
    render(
      <>
        <input id="elsewhere" aria-label="Elsewhere" />
        <PageActions
          actions={[pinballMap]}
          menu={[[{ key: "export", label: "Export to CSV", onSelect }]]}
          foldSteps={[["pinball-map"]]}
        />
      </>
    );
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    const sheet = await screen.findByRole("dialog", { name: "More" });
    await userEvent.click(
      within(sheet).getByRole("button", { name: "Export to CSV" })
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "More" })).toBeNull()
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByLabelText("Elsewhere")).toHaveFocus();
  });

  it("shows the create action first wherever the page lists it (list-views §3.11)", () => {
    mockPhone(false);
    stubLayout(400);
    renderMachines();
    expect(
      screen.getAllByRole("link").map((link) => link.getAttribute("aria-label"))
    ).toEqual(["Add Machine", "Pinball Map"]);
  });

  describe("Print… (list-views §3.11, §3.12)", () => {
    const stickers = printStickers("q=god");

    it("opens the only thing to print directly", () => {
      mockPhone(false);
      stubLayout(400);
      render(<PageActions actions={[]} print={[stickers]} menu={[]} />);
      expect(screen.getByRole("link", { name: "Print…" })).toHaveAttribute(
        "href",
        stickers.href
      );
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
    });

    it("opens a menu naming several, the print-queue count on Apron cards", async () => {
      mockPhone(false);
      stubLayout(500);
      render(
        <PageActions
          actions={[pinballMap]}
          print={[printApronCards(3), printSettingsSheets(), stickers]}
          menu={[[exportEntry]]}
          foldSteps={[["pinball-map"]]}
        />
      );
      const button = screen.getByRole("button", { name: "Print…" });
      expect(button).not.toHaveTextContent("3");
      await userEvent.click(button);
      const items = within(await screen.findByRole("menu")).getAllByRole(
        "menuitem"
      );
      expect(
        items.map((item) => item.getAttribute("aria-label") ?? item.textContent)
      ).toEqual([
        "Stickers",
        "Settings sheets",
        "Apron cards, 3 in your print queue",
      ]);
    });

    it("folds first, each thing named in full in ⋯", async () => {
      mockPhone(false);
      // Three icons need 140px with the tolerance, four need 184px.
      stubLayout(150);
      render(
        <PageActions
          actions={[pinballMap, addMachine]}
          print={[stickers, printSettingsSheets(), printApronCards(3)]}
          menu={[[exportEntry]]}
          foldSteps={[["pinball-map"]]}
        />
      );
      expect(
        screen.queryByRole("button", { name: "Print…" })
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: "Pinball Map" })
      ).toBeInTheDocument();
      const menu = await openMenu();
      expect(menuLabels(menu)).toEqual([
        "Print stickers",
        "Print settings sheets",
        "Print apron cards3",
        "Export to CSV",
      ]);
      expect(
        within(menu).getByRole("menuitem", {
          name: "Print apron cards, 3 in your print queue",
        })
      ).toHaveAttribute("href", "/m/apron-cards");
    });
  });
});
