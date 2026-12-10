import { describe, expect, it } from "vitest";
import { getMachineViewPreset } from "~/lib/machines/view/config";
import { STICKER_DEFAULTS } from "./defaults";
import { hasFromFilters, parseStickerQuery, stickerPageQuery } from "./query";

const PRESET = getMachineViewPreset("machines").defaultState;

describe("parseStickerQuery (coin-door-stickers §4)", () => {
  it("opens From filters with the list's search and filters, its sort and paging left out", () => {
    const query = parseStickerQuery(
      new URLSearchParams(
        "q=god&presence=all&owner=me&sort=year&dir=desc&page=3&pageSize=50&view=abc"
      )
    );
    expect(query.from).toBeNull();
    expect(query.fromQuery.toString()).toBe("q=god&presence=all&owner=me");
    // Cancel returns to the list exactly as it was (§4.2).
    expect(query.listQuery).toBe(
      "q=god&presence=all&owner=me&sort=year&dir=desc&page=3&pageSize=50&view=abc"
    );
  });

  it("keeps the page's own choices out of the list's query", () => {
    const query = parseStickerQuery(
      new URLSearchParams(
        "presence=all&from=status%3Dunplayable&skip=GZ,bad,GZ&add=MM,AFM&spares=off&ownerLine=off&noOwner=GZ&noOwnerAdd=MM"
      )
    );
    expect(query.listQuery).toBe("presence=all");
    expect(query.from).toBe("status=unplayable");
    expect(query.fromQuery.toString()).toBe("status=unplayable");
    expect(query.unchecked).toEqual(["GZ"]);
    expect(query.added).toEqual(["MM", "AFM"]);
    expect(query.spares).toBe(false);
    expect(query.showOwner).toBe(false);
    expect(query.noOwnerFrom).toEqual(["GZ"]);
    expect(query.noOwnerAdded).toEqual(["MM"]);
  });

  it("leaves an Option it does not set to the person's default (§4.15)", () => {
    const query = parseStickerQuery(new URLSearchParams("spares=maybe"));
    expect(query.spares).toBeNull();
    expect(query.showOwner).toBeNull();
    expect(query.unchecked).toEqual([]);
    expect(query.added).toEqual([]);
    expect(query.noOwnerFrom).toEqual([]);
    expect(query.noOwnerAdded).toEqual([]);
  });

  it("round-trips the page's choices after the list's query", () => {
    const href = stickerPageQuery(
      {
        listQuery: "q=god",
        from: "presence=all&q=god",
        unchecked: ["GZ"],
        added: ["MM", "TMNT"],
        spares: false,
        showOwner: true,
        noOwnerFrom: ["GZ"],
        noOwnerAdded: ["MM"],
      },
      STICKER_DEFAULTS
    );
    expect(href).toBe(
      "q=god&from=presence%3Dall%26q%3Dgod&skip=GZ&add=MM%2CTMNT&spares=off&noOwner=GZ&noOwnerAdd=MM"
    );
    const query = parseStickerQuery(new URLSearchParams(href));
    expect(query.listQuery).toBe("q=god");
    expect(query.fromQuery.toString()).toBe("presence=all&q=god");
    expect(query.unchecked).toEqual(["GZ"]);
    expect(query.added).toEqual(["MM", "TMNT"]);
    expect(query.spares).toBe(false);
    // Show owner is on, as by default, so the address leaves it out.
    expect(query.showOwner).toBeNull();
    expect(query.noOwnerFrom).toEqual(["GZ"]);
    expect(query.noOwnerAdded).toEqual(["MM"]);
  });

  it("writes an Option only where it differs from the person's defaults", () => {
    const state = {
      listQuery: "",
      from: null,
      unchecked: [],
      added: [],
      spares: true,
      showOwner: false,
      noOwnerFrom: [],
      noOwnerAdded: [],
    };
    const saved = { spares: false, showOwner: false };
    const href = stickerPageQuery(state, saved);
    expect(href).toBe("spares=on");
    const query = parseStickerQuery(new URLSearchParams(href));
    expect(query.spares).toBe(true);
    expect(query.showOwner).toBeNull();
    expect(stickerPageQuery({ ...state, spares: false }, saved)).toBe("");
  });
});

describe("hasFromFilters (coin-door-stickers §4.7)", () => {
  it("is false only with every filter and the search removed", () => {
    const none = { ...PRESET, presence: "all" as const };
    expect(hasFromFilters(none)).toBe(false);
    expect(hasFromFilters({ ...none, q: "  " })).toBe(false);
    expect(hasFromFilters(PRESET)).toBe(true);
    expect(hasFromFilters({ ...none, q: "god" })).toBe(true);
    expect(hasFromFilters({ ...none, tag: ["x"] })).toBe(true);
  });
});
