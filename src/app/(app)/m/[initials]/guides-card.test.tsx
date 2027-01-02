import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { guideLinkRows, NO_GUIDE_LINKS } from "~/lib/opdb/guides";
import { GuidesCard } from "./guides-card";

describe("GuidesCard", () => {
  it("lists each guide the machine has, in the spec's order, opening in a new tab", () => {
    render(
      <GuidesCard
        guides={guideLinkRows({
          rulesheetUrl: "https://pinballrulesheets.com/mm",
          bobsGuideUrl: null,
          pinballCardsUrl: "https://pinballcards.net/mm",
          pinballPrimerUrl: "https://pinballprimer.org/mm",
        })}
        variant="rail"
      />
    );
    const links = screen.getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "https://pinballprimer.org/mm",
      "https://pinballcards.net/mm",
      "https://pinballrulesheets.com/mm",
    ]);
    expect(links[2]).toHaveAccessibleName(
      "Rulesheet Full rules (opens in a new tab)"
    );
    for (const link of links) expect(link).toHaveAttribute("target", "_blank");
  });

  it("renders nothing when the machine has no guide links (spec 3.6)", () => {
    const { container } = render(
      <GuidesCard guides={guideLinkRows(NO_GUIDE_LINKS)} variant="hub" />
    );
    expect(container).toBeEmptyDOMElement();
  });
});
