import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import type { StickerPrintData } from "~/lib/machines/stickers/load";
import type { StickerMachine } from "~/lib/machines/stickers/run";
import { getMachineViewPreset } from "~/lib/machines/view/config";
import { PRODUCTION_SITE_URL } from "~/lib/url";
import { StickerPrintOptions } from "./StickerPrintOptions";

// The phone filter sheets are vaul drawers, which read matchMedia; jsdom has
// none.
window.matchMedia = vi.fn().mockImplementation(() => ({
  matches: false,
  media: "",
  onchange: null,
  addListener: vi.fn(),
  removeListener: vi.fn(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  dispatchEvent: vi.fn(),
}));

const navigation = vi.hoisted(() => {
  const replace = vi.fn();
  return { replace, router: { replace }, pathname: "/m/stickers/print" };
});

const saveAction = vi.hoisted(() => vi.fn());

vi.mock("~/app/(print)/m/stickers/print/actions", () => ({
  savePrintStickerDefaultsAction: saveAction,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => navigation.router,
  usePathname: () => navigation.pathname,
}));
// next/font runs only under the Next.js compiler.
vi.mock("~/components/machines/apron/fonts", () => ({
  barlow: { variable: "--apron-font-body", style: { fontFamily: "Barlow" } },
  barlowCondensed: {
    variable: "--apron-font-display",
    style: { fontFamily: "Barlow Condensed" },
  },
}));

const PRESET = getMachineViewPreset("machines").defaultState;

function machine(
  initials: string,
  name: string,
  ownerName: string | null = null
): StickerMachine {
  return { initials, name, ownerName, ownedByOrganization: false };
}

const CC = machine("CC", "Cactus Canyon");
const GZ = machine("GZ", "Godzilla", "Sarah K.");
const IJ = machine("IJ", "Indiana Jones: The Pinball Adventure", "Chris M.");
const MM = machine("MM", "Medieval Madness", "Tim F.");

function stickerData(
  overrides: Partial<StickerPrintData> = {}
): StickerPrintData {
  return {
    listQuery: "q=&sort=year",
    from: null,
    fromState: PRESET,
    options: { ownerOptions: [], tagOptions: [], collectionOptions: [] },
    signedIn: false,
    fromMachines: [CC, GZ, IJ],
    machines: [CC, GZ, IJ, MM],
    unchecked: [],
    added: [],
    spares: true,
    showOwner: true,
    organizationName: "APC",
    saved: null,
    noOwnerFrom: [],
    noOwnerAdded: [],
    scanSiteUrl: PRODUCTION_SITE_URL,
    ...overrides,
  };
}

/**
 * The page draws the desktop and phone layouts side by side and CSS shows
 * one; jsdom applies no CSS, so both are in the tree. The printed copy is
 * there too, hidden on screen.
 */
function renderStickers(overrides: Partial<StickerPrintData> = {}): {
  user: ReturnType<typeof userEvent.setup>;
  desk: ReturnType<typeof within>;
  printed: HTMLElement;
  rerender: (next: Partial<StickerPrintData>) => void;
} {
  const user = userEvent.setup();
  const view = render(<StickerPrintOptions data={stickerData(overrides)} />);
  const desk = view.container.querySelector<HTMLElement>(
    ".sticker-print__screen"
  );
  const printed = view.container.querySelector<HTMLElement>(
    ".sticker-print__flow"
  );
  if (!desk || !printed) throw new Error("expected the page's layouts");
  return {
    user,
    desk: within(desk),
    printed,
    rerender: (next) =>
      view.rerender(
        <StickerPrintOptions data={stickerData({ ...overrides, ...next })} />
      ),
  };
}

/** The owner lines on the printed sheets, in print order, null for none. */
function printedOwnerLines(printed: HTMLElement): (string | null)[] {
  return Array.from(printed.querySelectorAll(".sticker")).map(
    (sticker) => sticker.querySelector(".sticker__owner")?.textContent ?? null
  );
}

/** The machine names on the printed sheets, in print order. */
function printedNames(printed: HTMLElement): string[] {
  return Array.from(printed.querySelectorAll(".sticker__name")).map(
    (name) => name.textContent ?? ""
  );
}

function lastAddress(spy: MockInstance): URL {
  const href = spy.mock.calls.at(-1)?.[2];
  if (typeof href !== "string") throw new Error("expected an address");
  return new URL(href, "http://localhost");
}

describe("StickerPrintOptions", () => {
  let print: MockInstance<typeof window.print>;
  let replaceState: MockInstance<typeof window.history.replaceState>;

  beforeEach(() => {
    navigation.replace.mockReset();
    saveAction.mockReset();
    print = vi.spyOn(window, "print").mockImplementation(() => undefined);
    replaceState = vi.spyOn(window.history, "replaceState");
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("3.6, 3.7, 4.12: prints From filters, then Added by hand, then spares, and counts them", () => {
    const { desk, printed } = renderStickers({ added: ["MM"] });
    expect(desk.getByText("4 stickers · 1 sheet · 6 spares")).toBeVisible();
    expect(printedNames(printed)).toEqual([
      "Cactus Canyon",
      "Godzilla",
      "Indiana Jones: The Pinball Adventure",
      "Medieval Madness",
      "Cactus Canyon",
      "Godzilla",
      "Indiana Jones: The Pinball Adventure",
      "Medieval Madness",
      "Cactus Canyon",
      "Godzilla",
    ]);
    expect(printed.querySelector(".sticker-sheet__caption")).toHaveTextContent(
      "Coin door stickers · Sheet 1 of 1 · Print at 100%"
    );
  });

  it("2.3: every QR code points at production's scan hub, with no source", () => {
    const { printed } = renderStickers();
    expect(
      within(printed)
        .getAllByRole("img", { hidden: true })
        .map((code) => code.getAttribute("aria-label"))
    ).toContain(
      "QR code for https://pinpoint.austinpinballcollective.org/m/GZ/hub"
    );
  });

  it("4.5, 4.8: an unchecked machine stays listed, dimmed, and does not print", async () => {
    const { user, desk, printed } = renderStickers({ spares: false });
    expect(desk.getByText("3 of 3 print")).toBeVisible();

    await user.click(desk.getByRole("checkbox", { name: "Godzilla GZ" }));

    expect(desk.getByText("2 of 3 print")).toBeVisible();
    expect(
      desk.getByRole("checkbox", { name: "Godzilla GZ" })
    ).not.toBeChecked();
    expect(printedNames(printed)).toEqual([
      "Cactus Canyon",
      "Indiana Jones: The Pinball Adventure",
    ]);
    // Kept in the address without reloading the machines.
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(lastAddress(replaceState).searchParams.get("skip")).toBe("GZ");
  });

  it("4.6: an unchecked machine stays unchecked while it matches, and is checked again once it has left", async () => {
    const { user, desk, rerender } = renderStickers();
    await user.click(desk.getByRole("checkbox", { name: "Godzilla GZ" }));

    rerender({ fromMachines: [GZ, IJ] });
    expect(
      desk.getByRole("checkbox", { name: "Godzilla GZ" })
    ).not.toBeChecked();

    rerender({ fromMachines: [IJ] });
    rerender({ fromMachines: [GZ, IJ] });
    await waitFor(() => {
      expect(desk.getByRole("checkbox", { name: "Godzilla GZ" })).toBeChecked();
    });
  });

  it("4.4: removing a filter reloads From filters' machines without it", async () => {
    const { user, desk } = renderStickers();
    await user.click(
      desk.getByRole("button", { name: "Remove Presence filter" })
    );

    expect(navigation.replace).toHaveBeenCalledTimes(1);
    const href = navigation.replace.mock.calls[0]?.[0];
    if (typeof href !== "string") throw new Error("expected an href");
    const url = new URL(href, "http://localhost");
    expect(url.pathname).toBe("/m/stickers/print");
    expect(url.searchParams.get("from")).toBe("presence=all");
    // The list's own query rides along unchanged, for Cancel.
    expect(url.searchParams.get("sort")).toBe("year");
    expect(
      desk.queryByRole("button", { name: /^Presence:/ })
    ).not.toBeInTheDocument();
  });

  it("4.7, 4.12: with no filter and no search, lists no machines and Print is unavailable", async () => {
    const { user, desk } = renderStickers({
      fromState: { ...PRESET, presence: "all" },
      fromMachines: [],
    });
    const printButton = desk.getByRole("button", { name: "Print" });

    expect(printButton).toHaveAccessibleDescription("No machines to print");
    expect(printButton).toHaveAttribute("aria-disabled", "true");
    await user.click(printButton);
    expect(print).not.toHaveBeenCalled();
  });

  it("4.9: adds a machine by name, removes it, and Clear empties Added by hand", async () => {
    const { user, desk, printed } = renderStickers({
      fromMachines: [],
      fromState: { ...PRESET, presence: "all" },
      spares: false,
    });
    await user.click(desk.getByRole("combobox", { name: "Add machines" }));
    await user.click(screen.getByRole("option", { name: /Medieval Madness/ }));
    await user.click(desk.getByRole("combobox", { name: "Add machines" }));
    await user.click(screen.getByRole("option", { name: /Godzilla/ }));

    expect(printedNames(printed)).toEqual(["Medieval Madness", "Godzilla"]);
    expect(lastAddress(replaceState).searchParams.get("add")).toBe("MM,GZ");

    await user.click(
      desk.getByRole("button", { name: "Remove Medieval Madness" })
    );
    expect(printedNames(printed)).toEqual(["Godzilla"]);

    await user.click(desk.getByRole("button", { name: "Clear" }));
    expect(printedNames(printed)).toEqual([]);
    expect(lastAddress(replaceState).searchParams.get("add")).toBeNull();
  });

  it("2.7, 4.11: Show owner off leaves every sticker without an owner line", async () => {
    const { user, desk, printed } = renderStickers({ spares: false });
    expect(
      Array.from(printed.querySelectorAll(".sticker__owner")).map(
        (line) => line.textContent
      )
    ).toEqual([
      "On loan from a member of the APC",
      "On loan from Sarah K.",
      "On loan from Chris M.",
    ]);

    await user.click(desk.getByRole("checkbox", { name: "Show owner" }));

    expect(printed.querySelectorAll(".sticker__owner")).toHaveLength(0);
    expect(lastAddress(replaceState).searchParams.get("ownerLine")).toBe("off");
  });

  it("2.7: a machine the Organization account owns prints as part of its collection", () => {
    const sgate: StickerMachine = {
      ...machine("SGATE", "Stargate", "APC"),
      ownedByOrganization: true,
    };
    const { desk, printed } = renderStickers({
      spares: false,
      fromMachines: [sgate, GZ],
      machines: [sgate, GZ],
    });
    expect(
      within(desk.getByRole("list", { name: "From filters" })).getByRole(
        "checkbox",
        { name: "Part of the APC collection, on the Stargate sticker" }
      )
    ).toBeChecked();
    expect(printedOwnerLines(printed)).toEqual([
      "Part of the APC collection",
      "On loan from Sarah K.",
    ]);
  });

  it("2.7: with no Organization account, a machine without an owner prints no owner line", () => {
    const { desk, printed } = renderStickers({
      spares: false,
      organizationName: null,
    });
    const fromList = within(desk.getByRole("list", { name: "From filters" }));
    expect(fromList.getByText("No owner")).toBeInTheDocument();
    expect(printedOwnerLines(printed)).toEqual([
      null,
      "On loan from Sarah K.",
      "On loan from Chris M.",
    ]);
  });

  it("2.7: each row shows its owner line as printed, and unchecking it leaves only that entry's sticker without one", async () => {
    const { user, desk, printed } = renderStickers({
      spares: false,
      added: ["GZ"],
    });
    const fromList = within(desk.getByRole("list", { name: "From filters" }));
    const addedList = within(desk.getByRole("list", { name: "Added by hand" }));
    expect(
      fromList.getByRole("checkbox", {
        name: "On loan from a member of the APC, on the Cactus Canyon sticker",
      })
    ).toBeChecked();
    expect(
      fromList.getAllByRole("checkbox", { name: /^On loan from/ })
    ).toHaveLength(3);
    expect(printedOwnerLines(printed)).toEqual([
      "On loan from a member of the APC",
      "On loan from Sarah K.",
      "On loan from Chris M.",
      "On loan from Sarah K.",
    ]);

    const fromOwner = fromList.getByRole("checkbox", {
      name: "On loan from Sarah K., on the Godzilla sticker",
    });
    await user.click(fromOwner);

    expect(fromOwner).not.toBeChecked();
    expect(
      addedList.getByRole("checkbox", { name: /^On loan from Sarah K\./ })
    ).toBeChecked();
    expect(printedOwnerLines(printed)).toEqual([
      "On loan from a member of the APC",
      null,
      "On loan from Chris M.",
      "On loan from Sarah K.",
    ]);
    expect(navigation.replace).not.toHaveBeenCalled();
    const address = lastAddress(replaceState).searchParams;
    expect(address.get("noOwner")).toBe("GZ");
    expect(address.get("noOwnerAdd")).toBeNull();
  });

  it("2.7: an unchecked owner line stays unchecked while its machine matches, and is checked again once it has left", async () => {
    const { desk, printed, rerender } = renderStickers({
      spares: false,
      noOwnerFrom: ["GZ"],
    });
    const ownerBox = (): HTMLElement =>
      desk.getByRole("checkbox", { name: /^On loan from Sarah K\./ });
    expect(ownerBox()).not.toBeChecked();

    rerender({ fromMachines: [GZ, IJ] });
    expect(ownerBox()).not.toBeChecked();
    expect(printedOwnerLines(printed)).toEqual([null, "On loan from Chris M."]);

    rerender({ fromMachines: [IJ] });
    rerender({ fromMachines: [GZ, IJ] });
    await waitFor(() => {
      expect(ownerBox()).toBeChecked();
    });
  });

  it("2.7, 4.11: Show owner off hides every row's owner line", async () => {
    const { user, desk } = renderStickers({ added: ["MM"] });
    expect(
      desk.getAllByRole("checkbox", { name: /^On loan from/ })
    ).toHaveLength(4);

    await user.click(desk.getByRole("checkbox", { name: "Show owner" }));

    expect(
      desk.queryAllByRole("checkbox", { name: /^On loan from/ })
    ).toHaveLength(0);
  });

  describe("sticker print defaults (§4.15–§4.17)", () => {
    it("4.15, 4.16: Save reads as saved while the Options match the saved defaults, and saves only the Options", async () => {
      saveAction.mockResolvedValue({ ok: true, value: null });
      const { user, desk } = renderStickers({
        signedIn: true,
        saved: { spares: true, showOwner: true },
        added: ["MM"],
        noOwnerAdded: ["MM"],
      });
      expect(
        desk.getByRole("button", { name: "Saved as default" })
      ).toHaveAttribute("aria-disabled", "true");

      await user.click(desk.getByRole("checkbox", { name: "Show owner" }));
      const save = desk.getByRole("button", { name: "Save as default" });
      expect(save).toHaveAttribute("aria-disabled", "false");
      await user.click(save);

      expect(saveAction).toHaveBeenCalledWith({
        spares: true,
        showOwner: false,
      });
      expect(
        await desk.findByRole("button", { name: "Saved as default" })
      ).toHaveAttribute("aria-disabled", "true");
      // Now the default, Show owner off leaves the address.
      await user.click(
        desk.getByRole("checkbox", { name: "Fill empty positions with spares" })
      );
      const address = lastAddress(replaceState).searchParams;
      expect(address.get("ownerLine")).toBeNull();
      expect(address.get("spares")).toBe("off");
    });

    it("4.15: opens with the saved Options, and the address sets one apart from them", () => {
      const { desk, printed } = renderStickers({
        saved: { spares: false, showOwner: false },
        spares: false,
        showOwner: false,
      });
      expect(
        desk.getByRole("checkbox", { name: "Fill empty positions with spares" })
      ).not.toBeChecked();
      expect(
        desk.getByRole("checkbox", { name: "Show owner" })
      ).not.toBeChecked();
      expect(printedNames(printed)).toHaveLength(3);
      expect(printed.querySelectorAll(".sticker__owner")).toHaveLength(0);
    });

    it("4.17: Reset returns the Options to the saved defaults, and is unavailable while they match", async () => {
      const { user, desk } = renderStickers({
        saved: { spares: false, showOwner: true },
        spares: true,
      });
      const reset = desk.getByRole("button", { name: "Reset to default" });
      expect(reset).toHaveAttribute("aria-disabled", "false");

      await user.click(reset);

      expect(
        desk.getByRole("checkbox", { name: "Fill empty positions with spares" })
      ).not.toBeChecked();
      expect(reset).toHaveAttribute("aria-disabled", "true");
      expect(lastAddress(replaceState).searchParams.get("spares")).toBeNull();
    });

    it("4.17: without saved defaults, Reset returns to both Options on", async () => {
      const { user, desk } = renderStickers({ showOwner: false });
      await user.click(desk.getByRole("button", { name: "Reset to default" }));
      expect(desk.getByRole("checkbox", { name: "Show owner" })).toBeChecked();
      expect(
        desk.getByRole("checkbox", { name: "Fill empty positions with spares" })
      ).toBeChecked();
    });

    it("4.16: for someone signed out, Save is unavailable and says signing in enables it", async () => {
      const { user, desk } = renderStickers({ signedIn: false });
      const save = desk.getByRole("button", { name: "Save as default" });
      expect(save).toHaveAttribute("aria-disabled", "true");
      expect(save).toHaveAccessibleDescription("Sign in to save defaults");
      await user.click(save);
      expect(saveAction).not.toHaveBeenCalled();
    });

    it("shows a failed save's message", async () => {
      saveAction.mockResolvedValue({
        ok: false,
        code: "SERVER",
        message: "Your sticker defaults could not be saved. Try again.",
      });
      const { user, desk } = renderStickers({ signedIn: true });
      await user.click(desk.getByRole("checkbox", { name: "Show owner" }));
      await user.click(desk.getByRole("button", { name: "Save as default" }));
      expect(
        await desk.findByText(
          "Your sticker defaults could not be saved. Try again."
        )
      ).toBeVisible();
    });
  });

  it("4.11: spares off leaves the last sheet short", async () => {
    const { user, desk, printed } = renderStickers();
    await user.click(
      desk.getByRole("checkbox", { name: "Fill empty positions with spares" })
    );
    expect(printedNames(printed)).toHaveLength(3);
    expect(desk.getByText("3 stickers · 1 sheet · 0 spares")).toBeVisible();
  });

  it("4.2, 4.14: Print opens the browser's dialog, and Cancel returns to the list as it was", async () => {
    const { user, desk } = renderStickers();
    expect(desk.getByRole("link", { name: "Cancel" })).toHaveAttribute(
      "href",
      "/m?q=&sort=year"
    );
    await user.click(desk.getByRole("button", { name: "Print" }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  });
});
