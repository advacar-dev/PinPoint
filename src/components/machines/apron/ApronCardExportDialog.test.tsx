import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApronCardExportDialog } from "~/components/machines/apron/ApronCardExportDialog";
import { ApronCardPrintDialog } from "~/components/machines/apron/ApronCardPrintDialog";
import type { SavedCardFace } from "~/components/machines/apron/SavedCardDialog";
import { setApronCardsQueuedAction } from "~/app/(app)/m/apron-cards/actions";

vi.mock("~/components/machines/apron/fonts", () => ({
  barlow: { variable: "--apron-font-body", style: { fontFamily: "Barlow" } },
  barlowCondensed: {
    variable: "--apron-font-display",
    style: { fontFamily: "Barlow Condensed" },
  },
}));

vi.mock("~/app/(app)/m/apron-cards/actions", () => ({
  setApronCardsQueuedAction: vi.fn(),
}));

const BASE_CARD: SavedCardFace = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Standard",
  size: "stern",
  template: "standard",
  content: {
    name: "Godzilla",
    edition: null,
    manufacturer: "Stern",
    year: 2021,
    ownerName: "Tim",
    description: [{ kind: "paragraph", runs: [{ text: "Short rules." }] }],
    tip: [],
    tipEnabled: false,
    credits: { design: ["Keith Elwin"], art: ["Zombie Yeti"], code: [] },
    designEnabled: true,
    artEnabled: true,
    codeEnabled: false,
    hasPinTips: false,
  },
};

const OVERFLOW_CARD: SavedCardFace = {
  ...BASE_CARD,
  id: "22222222-2222-4222-8222-222222222222",
  name: "Long card",
  content: {
    ...BASE_CARD.content,
    description: [
      { kind: "paragraph", runs: [{ text: "OVERFLOW_CARD long body" }] },
    ],
  },
};

const originalFonts = Object.getOwnPropertyDescriptor(document, "fonts");

describe("ApronCardExportDialog and ApronCardPrintDialog", () => {
  beforeEach(() => {
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: {
        ready: Promise.resolve(),
        load: vi.fn(() => Promise.resolve([])),
      },
    });
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
      function (this: HTMLElement): number {
        return this.classList.contains("apron-card__text") &&
          (this.textContent?.includes("OVERFLOW_CARD") ?? false)
          ? 200
          : 0;
      }
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalFonts) {
      Object.defineProperty(document, "fonts", originalFonts);
    } else {
      Reflect.deleteProperty(document, "fonts");
    }
  });

  const choice = {
    machineName: "Godzilla",
    machineInitials: "GZ",
    scanUrl: "http://localhost:3000/m/GZ/hub",
  };

  it("blocks export for an overflowing card until the override is checked and resets on reopen", async () => {
    const user = userEvent.setup();
    render(
      <ApronCardExportDialog
        {...choice}
        cards={[OVERFLOW_CARD]}
        initialCardId={OVERFLOW_CARD.id}
      />
    );

    await user.click(screen.getByRole("button", { name: "Export" }));

    expect(await screen.findByText("Doesn't fit")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download PDF" })).toBeDisabled();
    expect(screen.queryByText(/print/i)).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("checkbox", { name: "Export with text cut off" })
    );
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Download PDF" })
      ).toBeEnabled();
    });

    // Close via Escape and reopen: the cut-off override resets to unchecked.
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    await user.click(screen.getByRole("button", { name: "Export" }));
    expect(await screen.findByText("Doesn't fit")).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "Export with text cut off" })
    ).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Download PDF" })).toBeDisabled();
  });

  it("prints an overflowing card from Print… only once the override is checked (§9.5, §9.6)", async () => {
    const user = userEvent.setup();
    render(
      <ApronCardPrintDialog
        {...choice}
        cards={[OVERFLOW_CARD]}
        initialCardId={OVERFLOW_CARD.id}
        queued={new Set()}
        queueCount={0}
        onQueuedChange={vi.fn()}
      />
    );

    await user.click(screen.getByRole("button", { name: "Print…" }));
    expect(await screen.findByText("Doesn't fit")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Print" })).toBeDisabled();

    await user.click(
      screen.getByRole("checkbox", { name: "Print with text cut off" })
    );
    expect(await screen.findByRole("link", { name: "Print" })).toHaveAttribute(
      "href",
      `/m/GZ/apron/print?card=${OVERFLOW_CARD.id}`
    );
  });

  it("queues a saved card from Print… and notifies parent state", async () => {
    const mockedQueue = vi.mocked(setApronCardsQueuedAction);
    mockedQueue.mockResolvedValue({ ok: true, value: { queuedCount: 1 } });
    const onQueuedChange = vi.fn();
    const user = userEvent.setup();

    render(
      <ApronCardPrintDialog
        {...choice}
        cards={[BASE_CARD]}
        initialCardId={BASE_CARD.id}
        queued={new Set()}
        queueCount={0}
        onQueuedChange={onQueuedChange}
      />
    );

    await user.click(screen.getByRole("button", { name: "Print…" }));
    await user.click(
      await screen.findByRole("button", { name: "Add Standard to print queue" })
    );

    await waitFor(() => {
      expect(mockedQueue).toHaveBeenCalledWith({
        cardIds: [BASE_CARD.id],
        queued: true,
      });
    });
    expect(onQueuedChange).toHaveBeenCalledWith(BASE_CARD.id, true, 1);
  });
});
