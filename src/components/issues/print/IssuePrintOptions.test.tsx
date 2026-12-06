import { act, cleanup, render, screen, within } from "@testing-library/react";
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
import type { IssuePrintData } from "~/lib/issues/print/load";
import {
  PRINT_DEFAULTS,
  printSettingsFromParam,
  type PrintSettings,
} from "~/lib/issues/print/settings";
import type { PrintIssue } from "~/lib/issues/print/sheets";
import { ISSUE_VIEW_PRESET } from "~/lib/issues/view/config";
import { IssuePrintOptions } from "./IssuePrintOptions";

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
  // One router object, as Next.js returns.
  return { replace, router: { replace }, pathname: "/issues/print" };
});
const saveAction = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  useRouter: () => navigation.router,
  usePathname: () => navigation.pathname,
}));
vi.mock("~/app/(print)/issues/print/actions", () => ({
  savePrintIssueDefaultsAction: saveAction,
}));

const ALEX = "11111111-1111-4111-8111-111111111111";
const OPEN_STATUS_LABELS = [
  "New",
  "Confirmed",
  "In Progress",
  "Need Parts",
  "Need Help",
  "Pending Owner",
];
const CLOSED_STATUS_LABELS = ["Fixed", "Won't Fix", "Duplicate"];

function issue(overrides: Partial<PrintIssue> = {}): PrintIssue {
  return {
    id: "AFM-41",
    initials: "AFM",
    number: 41,
    title: "Left flipper weak",
    description: "",
    machine: "Attack from Mars",
    status: "new",
    severity: "major",
    priority: "high",
    frequency: "intermittent",
    createdAt: "2026-11-20T15:00:00.000Z",
    updatedAt: "2026-11-28T15:00:00.000Z",
    assignee: null,
    reporter: "Alex",
    owner: null,
    presence: "on_the_floor",
    tags: {},
    ...overrides,
  };
}

function printData(overrides: Partial<IssuePrintData> = {}): IssuePrintData {
  return {
    list: { name: "Issues", kind: null, path: "/issues" },
    // The Page Preset: an Open list of machines on the floor.
    listState: ISSUE_VIEW_PRESET,
    listQuery: "",
    options: {
      machineOptions: [{ initials: "AFM", name: "Attack from Mars" }],
      people: [{ id: ALEX, name: "Alex" }],
      myMachines: [],
      tagOptions: [],
      collectionOptions: [],
    },
    issues: [issue()],
    tagTypes: [],
    settings: PRINT_DEFAULTS,
    saved: null,
    signedIn: true,
    now: "2026-12-01T18:00:00.000Z",
    ...overrides,
  };
}

function withFilters(filters: PrintSettings["filters"]): PrintSettings {
  return { ...PRINT_DEFAULTS, filters };
}

/**
 * Print options draws the desktop and phone layouts side by side and CSS
 * shows one (`md:flex` / `md:hidden`); jsdom applies no CSS, so both are in
 * the tree. Each test queries the layout it exercises.
 */
function renderPrint(overrides: Partial<IssuePrintData> = {}): {
  user: ReturnType<typeof userEvent.setup>;
  desk: ReturnType<typeof within>;
  phone: ReturnType<typeof within>;
} {
  const user = userEvent.setup();
  const { container } = render(
    <IssuePrintOptions data={printData(overrides)} />
  );
  const [desk, phone] = Array.from(
    container.querySelectorAll<HTMLElement>(".issue-print__screen")
  );
  if (!desk || !phone) throw new Error("expected desktop and phone layouts");
  return { user, desk: within(desk), phone: within(phone) };
}

/** The print address `router.replace` or `history.replaceState` was given. */
function printParam(href: unknown): {
  url: URL;
  settings: PrintSettings;
} {
  if (typeof href !== "string") throw new Error("expected an href");
  const url = new URL(href, "http://localhost");
  const settings = printSettingsFromParam(url.searchParams.get("print"));
  if (settings === null) throw new Error("expected print settings");
  return { url, settings };
}

describe("IssuePrintOptions", () => {
  let print: MockInstance<typeof window.print>;

  beforeEach(() => {
    navigation.replace.mockReset();
    saveAction.mockReset();
    print = vi.spyOn(window, "print").mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  describe("reloading and empty results (issues-list 9.18)", () => {
    it("9.18: while a print-filter change reloads, the preview is busy and Print is unavailable until it lands", async () => {
      let land: () => void = () => undefined;
      navigation.replace.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            land = resolve;
          })
      );
      const { user, desk } = renderPrint({
        settings: withFilters({ severity: [] }),
      });
      const preview = desk.getByRole("region", { name: "Print preview" });
      const printButton = desk.getByRole("button", { name: "Print" });
      expect(preview).toHaveAttribute("aria-busy", "false");

      await user.click(desk.getByRole("button", { name: "Severity: Any" }));
      await user.click(screen.getByRole("checkbox", { name: "Major" }));
      await user.keyboard("{Escape}");

      expect(preview).toHaveAttribute("aria-busy", "true");
      expect(printButton).toHaveAttribute("aria-disabled", "true");
      await user.click(printButton);
      expect(print).not.toHaveBeenCalled();

      // The navigation lands.
      await act(async () => {
        land();
        await Promise.resolve();
      });

      expect(preview).toHaveAttribute("aria-busy", "false");
      expect(printButton).toHaveAttribute("aria-disabled", "false");
      await user.click(printButton);
      expect(print).toHaveBeenCalledTimes(1);
    });

    it("9.18: with no matching issue, says so and Print is unavailable", async () => {
      const { user, desk } = renderPrint({ issues: [] });
      const printButton = desk.getByRole("button", { name: "Print" });

      expect(printButton).toHaveAccessibleDescription("No matching issues");
      expect(printButton).toHaveAttribute("aria-disabled", "true");
      await user.click(printButton);
      expect(print).not.toHaveBeenCalled();
    });
  });

  describe("print filters (issues-list 9.4, 9.5)", () => {
    it("9.4: a filter added at Any keeps the issues without reloading; choosing a value reloads them", async () => {
      const replaceState = vi.spyOn(window.history, "replaceState");
      const { user, desk } = renderPrint({ listQuery: "sort=created" });

      await user.click(desk.getByRole("button", { name: "Add filter" }));
      await user.click(screen.getByRole("button", { name: "Severity" }));

      expect(navigation.replace).not.toHaveBeenCalled();
      expect(replaceState).toHaveBeenCalledTimes(1);

      // Adding a filter opens its control (9.5).
      await user.click(
        within(
          screen.getByRole("dialog", { name: "Filter by severity" })
        ).getByRole("checkbox", { name: "Major" })
      );

      expect(navigation.replace).toHaveBeenCalledTimes(1);
      const [href, options] = navigation.replace.mock.calls[0] ?? [];
      const { url, settings } = printParam(href);
      expect(url.pathname).toBe("/issues/print");
      // The list's own query rides along under the print settings.
      expect(url.searchParams.get("sort")).toBe("created");
      expect(settings.filters).toEqual({ severity: ["major"] });
      expect(options).toEqual({ scroll: false });
    });

    it("9.4: Watching is added on and reads Watching: On", async () => {
      const { user, desk } = renderPrint();

      await user.click(desk.getByRole("button", { name: "Add filter" }));
      await user.click(screen.getByRole("button", { name: "Watching" }));

      expect(
        desk.getByRole("button", { name: "Watching: On" })
      ).toBeInTheDocument();
      // Unlike a filter added at Any, Watching narrows at once.
      expect(navigation.replace).toHaveBeenCalledTimes(1);
    });

    it.each([
      {
        list: "an Open list offers only open statuses",
        status: ISSUE_VIEW_PRESET.status,
        offered: OPEN_STATUS_LABELS,
        withheld: CLOSED_STATUS_LABELS,
      },
      {
        list: "a list of every status offers every status",
        status: [],
        offered: [...OPEN_STATUS_LABELS, ...CLOSED_STATUS_LABELS],
        withheld: [],
      },
    ])(
      "9.4: a Status print filter on $list",
      async ({ status, offered, withheld }) => {
        const { user, desk } = renderPrint({
          listState: { ...ISSUE_VIEW_PRESET, status: [...status] },
          settings: withFilters({ status: [] }),
        });

        await user.click(desk.getByRole("button", { name: "Status: Any" }));
        const picker = screen.getByRole("dialog", {
          name: "Filter by status",
        });

        for (const label of offered) {
          expect(
            within(picker).getByRole("checkbox", { name: label })
          ).toBeInTheDocument();
        }
        for (const label of withheld) {
          expect(
            within(picker).queryByRole("checkbox", { name: label })
          ).not.toBeInTheDocument();
        }
      }
    );

    it("9.5: Escape closes Add filter and returns focus to it", async () => {
      const { user, desk } = renderPrint();
      const addFilter = desk.getByRole("button", { name: "Add filter" });

      await user.click(addFilter);
      expect(
        screen.getByRole("dialog", { name: "Add filter" })
      ).toBeInTheDocument();
      await user.keyboard("{Escape}");

      expect(
        screen.queryByRole("dialog", { name: "Add filter" })
      ).not.toBeInTheDocument();
      expect(addFilter).toHaveFocus();
    });
  });

  describe("sheet header (issues-list 9.22)", () => {
    it("9.22: names a field both the list and a print filter set once, with the print filter's value", () => {
      const { desk } = renderPrint({
        settings: withFilters({ status: ["new"] }),
      });
      const preview = within(
        desk.getByRole("region", { name: "Print preview" })
      );

      const statusParts = preview.getAllByText("Status:");
      expect(statusParts).toHaveLength(1);
      expect(statusParts[0]?.parentElement).toHaveTextContent("Status: New");
      // The list's other filters still name the list's own value.
      expect(
        preview.getByText("Machine presence:").parentElement
      ).toHaveTextContent("Machine presence: On the Floor");
    });
  });

  describe("print defaults (issues-list 9.16, 9.17, 9.32)", () => {
    it("9.17: Save reads as saved while the choices match the saved defaults, and saves changed ones", async () => {
      saveAction.mockResolvedValue({ ok: true, value: null });
      const { user, desk } = renderPrint({ saved: PRINT_DEFAULTS });

      expect(
        desk.getByRole("button", { name: "Saved as default" })
      ).toHaveAttribute("aria-disabled", "true");

      await user.selectOptions(desk.getByLabelText("Group by"), "status");
      const save = desk.getByRole("button", { name: "Save as default" });
      expect(save).toHaveAttribute("aria-disabled", "false");

      await user.click(save);

      expect(saveAction).toHaveBeenCalledWith(
        expect.objectContaining({ groupBy: "status", filters: {} })
      );
      expect(
        await desk.findByRole("button", { name: "Saved as default" })
      ).toHaveAttribute("aria-disabled", "true");
    });

    it("9.32: a print filter set back to Any leaves Reset unavailable", async () => {
      const { user, desk } = renderPrint({
        settings: withFilters({ severity: [] }),
      });
      const reset = desk.getByRole("button", { name: "Reset to default" });
      expect(reset).toHaveAttribute("aria-disabled", "true");

      await user.click(desk.getByRole("button", { name: "Severity: Any" }));
      const major = screen.getByRole("checkbox", { name: "Major" });
      await user.click(major);
      expect(reset).toHaveAttribute("aria-disabled", "false");

      await user.click(major);
      expect(reset).toHaveAttribute("aria-disabled", "true");
    });

    it("9.17: for someone signed out, Save is unavailable and says signing in enables it", async () => {
      const { user, desk } = renderPrint({ signedIn: false });
      const save = desk.getByRole("button", { name: "Save as default" });

      expect(save).toHaveAttribute("aria-disabled", "true");
      expect(save).toHaveAccessibleDescription("Sign in to save defaults");
      await user.click(save);
      expect(saveAction).not.toHaveBeenCalled();
    });

    it("9.16: a save call that rejects shows the error and Save can be tried again", async () => {
      saveAction.mockRejectedValue(new Error("network"));
      const { user, desk } = renderPrint();

      await user.click(desk.getByRole("button", { name: "Save as default" }));

      expect(
        await desk.findByText(
          "Your print defaults could not be saved. Try again."
        )
      ).toBeInTheDocument();
      expect(
        desk.getByRole("button", { name: "Save as default" })
      ).toHaveAttribute("aria-disabled", "false");
    });

    it("9.16: a failed save shows the error, with an icon, where it is announced", async () => {
      const message = "Your print defaults could not be saved. Try again.";
      saveAction.mockResolvedValue({ ok: false, code: "SERVER", message });
      const { user, desk } = renderPrint();

      await user.click(desk.getByRole("button", { name: "Save as default" }));

      const error = await desk.findByText(message);
      expect(error.closest("[aria-live='polite']")).not.toBeNull();
      expect(error.querySelector("svg")).not.toBeNull();
      // The person can try again.
      expect(
        desk.getByRole("button", { name: "Save as default" })
      ).toHaveAttribute("aria-disabled", "false");
    });
  });

  it("9.2: Cancel returns to the list with its own query", () => {
    const { desk, phone } = renderPrint({
      list: { name: "Back room", kind: "Collection", path: "/c/abc/issues" },
      listQuery: "status=all&sort=created&page=2",
    });

    for (const layout of [desk, phone]) {
      expect(layout.getByRole("link", { name: "Cancel" })).toHaveAttribute(
        "href",
        "/c/abc/issues?status=all&sort=created&page=2"
      );
    }
  });

  describe("on phones (issues-list 9.19, 9.5)", () => {
    it("9.19: Preview adds a history entry", async () => {
      const pushState = vi.spyOn(window.history, "pushState");
      const { user, phone } = renderPrint();

      await user.click(phone.getByRole("button", { name: "Preview" }));

      expect(pushState).toHaveBeenCalledTimes(1);
      expect(pushState).toHaveBeenCalledWith({ printPreview: true }, "");
      expect(
        phone.getByRole("region", { name: "Print preview" })
      ).toBeInTheDocument();
    });

    it("9.19: Back from the preview returns to the options", async () => {
      const { user, phone } = renderPrint();
      await user.click(phone.getByRole("button", { name: "Preview" }));
      expect(
        phone.queryByRole("button", { name: "Preview" })
      ).not.toBeInTheDocument();

      act(() => {
        window.dispatchEvent(new PopStateEvent("popstate"));
      });

      expect(
        phone.getByRole("button", { name: "Preview" })
      ).toBeInTheDocument();
      expect(
        phone.queryByRole("region", { name: "Print preview" })
      ).not.toBeInTheDocument();
    });

    it("9.19: Options leaves the preview through history, so Back does not leave the page", async () => {
      const back = vi
        .spyOn(window.history, "back")
        .mockImplementation(() =>
          window.dispatchEvent(new PopStateEvent("popstate"))
        );
      const { user, phone } = renderPrint();
      await user.click(phone.getByRole("button", { name: "Preview" }));

      await user.click(phone.getByRole("button", { name: "Options" }));

      expect(back).toHaveBeenCalledTimes(1);
      expect(
        phone.getByRole("button", { name: "Preview" })
      ).toBeInTheDocument();
    });

    it("9.5: a print filter opens its control in a bottom sheet", async () => {
      const { user, phone } = renderPrint({
        settings: withFilters({ severity: [] }),
      });

      await user.click(phone.getByRole("button", { name: "Severity: Any" }));

      const sheet = await screen.findByRole("dialog", { name: "Severity" });
      expect(
        within(sheet).getByRole("checkbox", { name: "Major" })
      ).toBeInTheDocument();
      await user.click(within(sheet).getByRole("button", { name: "Done" }));
      expect(
        screen.queryByRole("dialog", { name: "Severity" })
      ).not.toBeInTheDocument();
    });
  });
});
