/**
 * When the print dialog opens on its own (settings-sheets §2.8): once, after
 * the web font loads, and never after leaving the page.
 */
import { StrictMode } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SettingsSheetPrint } from "./SettingsSheetPrint";

const print = vi.fn();
let loadFonts: () => void;

beforeEach(() => {
  print.mockClear();
  vi.stubGlobal("print", print);
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => {
    run(0);
    return 0;
  });
  const ready = new Promise<void>((resolve) => {
    loadFonts = resolve;
  });
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { ready },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "fonts");
});

function renderSheet(): ReturnType<typeof render> {
  return render(
    <StrictMode>
      <SettingsSheetPrint
        backHref="/m/settings-sheets"
        sheet={{ machines: [], unchanged: [] }}
        direction="setup"
        coverage="differences"
        labels={{
          fromDefault: "Default House",
          toDefault: "Default Tournament",
          from: "House",
          to: "Tournament",
        }}
        printedAt="2026-12-31T18:00:00.000Z"
      />
    </StrictMode>
  );
}

async function finishLoadingFonts(): Promise<void> {
  await act(async () => {
    loadFonts();
    await Promise.resolve();
  });
}

describe("SettingsSheetPrint", () => {
  it("prints once, after the font loads", async () => {
    renderSheet();
    expect(print).not.toHaveBeenCalled();

    await finishLoadingFonts();
    expect(print).toHaveBeenCalledTimes(1);
  });

  it("does not print after leaving the page", async () => {
    const { unmount } = renderSheet();
    unmount();

    await finishLoadingFonts();
    expect(print).not.toHaveBeenCalled();
  });
});
