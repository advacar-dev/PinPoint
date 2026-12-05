import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ClampedDescription } from "./ClampedDescription";

class MockResizeObserver {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
}
vi.stubGlobal("ResizeObserver", MockResizeObserver);

// jsdom does no layout, so scrollHeight and clientHeight are both 0. Stand in
// for the browser: a clamped description reports more content than it shows.
function mockLayout(scrollHeight: number, clientHeight: number): void {
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(
    scrollHeight
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
    clientHeight
  );
}

describe("ClampedDescription", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shows no toggle when the text fits in three lines", () => {
    mockLayout(60, 60);
    render(<ClampedDescription>Short description.</ClampedDescription>);

    expect(screen.getByText("Short description.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("toggles between Show more and Show less when the text overflows", async () => {
    mockLayout(200, 60);
    render(<ClampedDescription>A long description.</ClampedDescription>);

    const more = screen.getByRole("button", { name: "Show more" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    const region = document.getElementById(
      more.getAttribute("aria-controls") ?? ""
    );
    expect(region).toHaveTextContent("A long description.");

    await userEvent.click(more);
    const less = screen.getByRole("button", { name: "Show less" });
    expect(less).toHaveAttribute("aria-expanded", "true");

    await userEvent.click(less);
    expect(screen.getByRole("button", { name: "Show more" })).toHaveAttribute(
      "aria-expanded",
      "false"
    );
  });

  it("keeps Show less after a font load that finishes once the text is expanded", async () => {
    mockLayout(200, 60);
    let fontsLoaded = (): void => undefined;
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: {
        ready: new Promise<void>((resolve) => {
          fontsLoaded = resolve;
        }),
      },
    });
    try {
      render(<ClampedDescription>A long description.</ClampedDescription>);
      await userEvent.click(screen.getByRole("button", { name: "Show more" }));
      // Expanded, the box no longer overflows.
      mockLayout(60, 60);
      fontsLoaded();
      await act(async () => {
        await Promise.resolve();
      });

      expect(
        screen.getByRole("button", { name: "Show less" })
      ).toBeInTheDocument();
    } finally {
      Reflect.deleteProperty(document, "fonts");
    }
  });

  it("keeps keyboard focus on the toggle as it switches between Show more and Show less", async () => {
    mockLayout(200, 60);
    const user = userEvent.setup();
    render(<ClampedDescription>A long description.</ClampedDescription>);

    screen.getByRole("button", { name: "Show more" }).focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "Show less" })).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "Show more" })).toHaveFocus();
  });

  describe("placing Show more at the end of the last shown line (4.12)", () => {
    // A 400px-wide box clamped to two 21px lines, text 17px tall per line,
    // and a third line the clamp hides. "Show more" is 80px wide and the
    // "… " before it 10px.
    const BOX = { left: 0, top: 0, width: 400 };
    const line = (top: number, right: number): DOMRect =>
      ({
        top,
        bottom: top + 17,
        left: 0,
        right,
        width: right,
        height: 17,
      }) as DOMRect;

    /** Lays out each text node, by its text, on the given line boxes. */
    function mockLines(lines: Record<string, DOMRect[]>): void {
      mockLayout(200, 42);
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(
        21
      );
      vi.spyOn(
        HTMLElement.prototype,
        "getBoundingClientRect"
      ).mockImplementation(function (this: HTMLElement) {
        const width = this.closest("button")
          ? this.textContent === "Show more"
            ? 80
            : 10
          : BOX.width;
        return {
          ...BOX,
          width,
          right: width,
          bottom: 42,
          height: 42,
        } as DOMRect;
      });
      Object.defineProperty(Range.prototype, "getClientRects", {
        configurable: true,
        value(this: Range) {
          return lines[this.startContainer.textContent ?? ""] ?? [];
        },
      });
    }

    afterEach(() => {
      Reflect.deleteProperty(Range.prototype, "getClientRects");
    });

    it("leads with … at a last shown line whose text continues below the clamp", () => {
      // The second line wraps early before a long word on the hidden third.
      mockLines({
        "A long description.": [line(2, 400), line(23, 120), line(44, 390)],
      });
      render(<ClampedDescription>A long description.</ClampedDescription>);

      const more = screen.getByRole("button", { name: "Show more" });
      expect(more).toHaveStyle({ left: "120px", top: "21px" });
      expect(more).toHaveClass("bg-background");
      expect(more).toHaveTextContent("… Show more");
    });

    it("drops the … when the last shown line ends its paragraph", () => {
      mockLines({
        "First paragraph.": [line(2, 400)],
        // A trailing zero-width rect (collapsed whitespace) is not text.
        "Second paragraph.": [line(23, 120), { ...line(23, 120), width: 0 }],
        // Hidden below the clamp: its far-right end must not count.
        "Third paragraph.": [line(44, 390)],
      });
      render(
        <ClampedDescription>
          <p>First paragraph.</p>
          <p>Second paragraph.</p>
          <p>Third paragraph.</p>
        </ClampedDescription>
      );

      const more = screen.getByRole("button", { name: "Show more" });
      expect(more).toHaveStyle({ left: "120px" });
      expect(more).toHaveTextContent(/^Show more$/);
    });

    it("covers the end of a last shown line that runs to the box's edge", () => {
      mockLines({
        "A long description.": [line(2, 400), line(23, 390), line(44, 390)],
      });
      render(<ClampedDescription>A long description.</ClampedDescription>);

      // 400 wide, less the 24px fade and the 90px "… Show more".
      const more = screen.getByRole("button", { name: "Show more" });
      expect(more).toHaveStyle({ left: "286px" });
      expect(more).not.toHaveClass("bg-background");
      expect(more).toHaveTextContent("… Show more");
    });
  });
});
