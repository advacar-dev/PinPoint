import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { MachinesPageActions } from "./MachinesPageActions";

async function openPrint(): Promise<HTMLElement> {
  await userEvent.click(screen.getByRole("button", { name: "Print…" }));
  return screen.findByRole("menu");
}

/** Machine-views §6.6–§6.8 and apron-cards §13.4. */
describe("MachinesPageActions", () => {
  it("shows Add Machine, Pinball Map, then Print…", () => {
    render(
      <MachinesPageActions
        canViewLineup
        canCreateMachine
        canPrintApronCards={false}
        apronQueueCount={0}
        stickerQuery=""
      />
    );
    const names = [
      ...screen.getAllByRole("link"),
      ...screen.getAllByRole("button"),
    ].map((element) => element.getAttribute("aria-label"));
    expect(names).toEqual(["Add Machine", "Pinball Map", "Print…"]);
    expect(screen.getByRole("link", { name: "Add Machine" })).toHaveClass(
      "bg-primary"
    );
  });

  it("holds what can be printed in Print…, the queue count on Apron cards only", async () => {
    render(
      <MachinesPageActions
        canViewLineup={false}
        canCreateMachine={false}
        canPrintApronCards
        apronQueueCount={3}
        stickerQuery=""
      />
    );
    expect(screen.queryByText("3")).not.toBeInTheDocument();

    const menu = await openPrint();
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.getAttribute("aria-label") ?? item.textContent)
    ).toEqual([
      "Stickers",
      "Settings sheets",
      "Apron cards, 3 in your print queue",
    ]);
    expect(
      within(menu).getByRole("menuitem", {
        name: "Apron cards, 3 in your print queue",
      })
    ).toHaveAttribute("href", "/m/apron-cards");
  });

  it("offers everyone stickers and settings sheets, and apron cards only to those who can print them", async () => {
    render(
      <MachinesPageActions
        canViewLineup={false}
        canCreateMachine={false}
        canPrintApronCards={false}
        apronQueueCount={0}
        stickerQuery=""
      />
    );
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    const menu = await openPrint();
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent)
    ).toEqual(["Stickers", "Settings sheets"]);
  });

  it("carries the list's search and filters to Print stickers (coin-door-stickers §4.4)", async () => {
    render(
      <MachinesPageActions
        canViewLineup={false}
        canCreateMachine={false}
        canPrintApronCards={false}
        apronQueueCount={0}
        stickerQuery="q=god&presence=all"
      />
    );
    const menu = await openPrint();
    expect(
      within(menu).getByRole("menuitem", { name: "Stickers" })
    ).toHaveAttribute("href", "/m/stickers/print?q=god&presence=all");
  });
});
