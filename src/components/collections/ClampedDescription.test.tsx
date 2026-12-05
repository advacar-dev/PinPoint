import { render, screen } from "@testing-library/react";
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
    // and a third line the clamp hides. Show more's label is 80px wide.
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

    function mockLines(lastShownRight: number): void {
      mockLayout(200, 42);
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(
        21
      );
      vi.spyOn(
        HTMLElement.prototype,
        "getBoundingClientRect"
      ).mockImplementation(function (this: HTMLElement) {
        const width = this.closest("button") ? 80 : BOX.width;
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
        value: () => [
          line(2, 400),
          line(23, lastShownRight),
          // Hidden below the clamp: its far-right end must not count.
          line(44, 390),
        ],
      });
    }

    afterEach(() => {
      Reflect.deleteProperty(Range.prototype, "getClientRects");
    });

    it("follows a last shown line that ends short, such as a paragraph's end", () => {
      mockLines(120);
      render(<ClampedDescription>A long description.</ClampedDescription>);

      const more = screen.getByRole("button", { name: "Show more" });
      expect(more).toHaveStyle({ left: "120px", top: "21px" });
      expect(more).toHaveClass("bg-background");
    });

    it("covers the end of a last shown line that runs to the box's edge", () => {
      mockLines(390);
      render(<ClampedDescription>A long description.</ClampedDescription>);

      // 400 wide, less the 24px fade and the 80px label.
      const more = screen.getByRole("button", { name: "Show more" });
      expect(more).toHaveStyle({ left: "296px" });
      expect(more).not.toHaveClass("bg-background");
    });
  });
});
