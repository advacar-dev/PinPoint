import { describe, expect, it } from "vitest";
import {
  buildStickerRun,
  stickerOwnerLine,
  paginateStickers,
  stickerRunCountLine,
  stickerRunStickers,
  STICKERS_PER_SHEET,
  type Sticker,
  type StickerMachine,
} from "./run";

function machine(initials: string): StickerMachine {
  return {
    initials,
    name: `Machine ${initials}`,
    ownerName: null,
    ownedByOrganization: false,
  };
}

/** Owner lines on, none unchecked. */
const OWNERS = {
  showOwner: true,
  organizationName: "APC",
  noOwnerFrom: new Set<string>(),
  noOwnerAdded: new Set<string>(),
};

const CC = machine("CC");
const GZ = machine("GZ");
const IJ = machine("IJ");
const TNG = machine("TNG");
const MM = machine("MM");
const TMNT = machine("TMNT");

const initialsOf = (stickers: readonly Sticker[]): string[] =>
  stickers.map((sticker) => sticker.machine.initials);

describe("stickerRunStickers (coin-door-stickers §3.6)", () => {
  it("lists From filters' checked machines, then Added by hand's in the order added", () => {
    expect(
      stickerRunStickers({
        ...OWNERS,
        fromFilters: [CC, GZ, IJ, TNG],
        unchecked: new Set(["TNG"]),
        added: [TMNT, MM],
      }).map((entry) => entry.machine.initials)
    ).toEqual(["CC", "GZ", "IJ", "TMNT", "MM"]);
  });

  it("prints a machine in both lists once for each list", () => {
    expect(
      stickerRunStickers({
        ...OWNERS,
        fromFilters: [CC, GZ],
        unchecked: new Set(),
        added: [GZ],
      }).map((entry) => entry.machine.initials)
    ).toEqual(["CC", "GZ", "GZ"]);
  });

  it("prints a machine once per list however often it appears in it", () => {
    expect(
      stickerRunStickers({
        ...OWNERS,
        fromFilters: [CC, CC],
        unchecked: new Set(),
        added: [MM, MM],
      }).map((entry) => entry.machine.initials)
    ).toEqual(["CC", "MM"]);
  });

  it("leaves out an unchecked machine only from From filters", () => {
    expect(
      stickerRunStickers({
        ...OWNERS,
        fromFilters: [CC, GZ],
        unchecked: new Set(["GZ"]),
        added: [GZ],
      }).map((entry) => entry.machine.initials)
    ).toEqual(["CC", "GZ"]);
  });
});

describe("buildStickerRun (coin-door-stickers §3.7)", () => {
  it("fills the last sheet with spares repeating the run in order", () => {
    const run = buildStickerRun({
      ...OWNERS,
      fromFilters: [CC, GZ, IJ],
      unchecked: new Set(),
      added: [TMNT, MM],
      spares: true,
    });
    expect(run.sheets).toHaveLength(1);
    expect(initialsOf(run.sheets[0] ?? [])).toEqual([
      "CC",
      "GZ",
      "IJ",
      "TMNT",
      "MM",
      "CC",
      "GZ",
      "IJ",
      "TMNT",
      "MM",
    ]);
    expect(run.sheets[0]?.map((sticker) => sticker.spare)).toEqual([
      false,
      false,
      false,
      false,
      false,
      true,
      true,
      true,
      true,
      true,
    ]);
    expect(run.stickers).toBe(5);
    expect(run.spares).toBe(5);
  });

  it("repeats a short run more than once to fill the sheet", () => {
    const run = buildStickerRun({
      ...OWNERS,
      fromFilters: [],
      unchecked: new Set(),
      added: [CC, GZ, IJ],
      spares: true,
    });
    expect(initialsOf(run.sheets[0] ?? [])).toEqual([
      "CC",
      "GZ",
      "IJ",
      "CC",
      "GZ",
      "IJ",
      "CC",
      "GZ",
      "IJ",
      "CC",
    ]);
    expect(run.spares).toBe(7);
  });

  it("only fills the last sheet, and adds none to a full one", () => {
    const twelve = Array.from({ length: 12 }, (_, index) =>
      machine(`M${String(index).padStart(2, "0")}`)
    );
    const run = buildStickerRun({
      ...OWNERS,
      fromFilters: twelve,
      unchecked: new Set(),
      added: [],
      spares: true,
    });
    expect(run.sheets.map((sheet) => sheet.length)).toEqual([10, 10]);
    expect(initialsOf(run.sheets[1] ?? []).slice(2)).toEqual(
      initialsOf(run.sheets[0] ?? []).slice(0, 8)
    );
    expect(run.spares).toBe(8);

    const full = buildStickerRun({
      ...OWNERS,
      fromFilters: twelve.slice(0, 10),
      unchecked: new Set(),
      added: [],
      spares: true,
    });
    expect(full.sheets).toHaveLength(1);
    expect(full.spares).toBe(0);
  });

  it("leaves the last sheet short with spares off", () => {
    const run = buildStickerRun({
      ...OWNERS,
      fromFilters: [CC, GZ, IJ],
      unchecked: new Set(),
      added: [],
      spares: false,
    });
    expect(run.sheets.map((sheet) => sheet.length)).toEqual([3]);
    expect(run.spares).toBe(0);
  });

  it("prints nothing when no machine is in the run", () => {
    const run = buildStickerRun({
      ...OWNERS,
      fromFilters: [CC],
      unchecked: new Set(["CC"]),
      added: [],
      spares: true,
    });
    expect(run).toEqual({ sheets: [], stickers: 0, spares: 0 });
  });
});

describe("paginateStickers", () => {
  it("puts ten stickers on each sheet, in order", () => {
    const stickers = Array.from({ length: 23 }, (_, index) => ({
      machine: machine(`M${String(index).padStart(2, "0")}`),
      ownerLine: null,
      spare: false,
    }));
    const sheets = paginateStickers(stickers);
    expect(sheets.map((sheet) => sheet.length)).toEqual([10, 10, 3]);
    expect(sheets.flat()).toEqual(stickers);
    expect(STICKERS_PER_SHEET).toBe(10);
  });
});

describe("stickerRunCountLine (coin-door-stickers §4.12)", () => {
  it("counts stickers, sheets, and spares", () => {
    expect(
      stickerRunCountLine(
        buildStickerRun({
          ...OWNERS,
          fromFilters: [CC, GZ, IJ, TMNT, MM],
          unchecked: new Set(),
          added: [],
          spares: true,
        })
      )
    ).toBe("5 stickers · 1 sheet · 5 spares");
    expect(
      stickerRunCountLine(
        buildStickerRun({
          ...OWNERS,
          fromFilters: [CC],
          unchecked: new Set(),
          added: [],
          spares: false,
        })
      )
    ).toBe("1 sticker · 1 sheet · 0 spares");
  });

  it("says when no machine would print", () => {
    expect(stickerRunCountLine({ sheets: [], stickers: 0, spares: 0 })).toBe(
      "No machines to print"
    );
  });
});

describe("owner lines (coin-door-stickers §2.7)", () => {
  const owned = (initials: string, owner: string): StickerMachine => ({
    initials,
    name: `Machine ${initials}`,
    ownerName: owner,
    ownedByOrganization: false,
  });
  const AFM = owned("AFM", "Dana R.");
  const TAF = owned("TAF", "Luis G.");
  const SGATE: StickerMachine = {
    ...owned("SGATE", "APC"),
    ownedByOrganization: true,
  };

  it("credits a member's loan, the Organization account's own collection, or a member of the Organization account", () => {
    expect(stickerOwnerLine(AFM, "APC")).toBe("On loan from Dana R.");
    expect(stickerOwnerLine(SGATE, "APC")).toBe("Part of the APC collection");
    expect(stickerOwnerLine(CC, "APC")).toBe(
      "On loan from a member of the APC"
    );
  });

  it("names whatever the Organization account is called, and leaves an unowned machine's line off without one", () => {
    expect(stickerOwnerLine(CC, "Pinball Pete's")).toBe(
      "On loan from a member of the Pinball Pete's"
    );
    expect(stickerOwnerLine(CC, null)).toBeNull();
    expect(stickerOwnerLine(AFM, null)).toBe("On loan from Dana R.");
  });

  it("prints the owner line the page shows", () => {
    expect(
      stickerRunStickers({
        ...OWNERS,
        fromFilters: [AFM, CC],
        unchecked: new Set(),
        added: [],
      }).map((sticker) => sticker.ownerLine)
    ).toEqual(["On loan from Dana R.", "On loan from a member of the APC"]);
  });

  it("leaves the owner line off only the list entry it was unchecked on", () => {
    expect(
      stickerRunStickers({
        showOwner: true,
        organizationName: "APC",
        noOwnerFrom: new Set(["AFM"]),
        noOwnerAdded: new Set(["TAF"]),
        fromFilters: [AFM, TAF],
        unchecked: new Set(),
        added: [AFM, TAF],
      }).map((sticker) => sticker.ownerLine)
    ).toEqual([null, "On loan from Luis G.", "On loan from Dana R.", null]);
  });

  it("prints no owner line at all with Show owner off", () => {
    expect(
      stickerRunStickers({
        ...OWNERS,
        showOwner: false,
        fromFilters: [AFM],
        unchecked: new Set(),
        added: [TAF],
      }).map((sticker) => sticker.ownerLine)
    ).toEqual([null, null]);
  });

  it("repeats each entry's owner line on its spares", () => {
    const run = buildStickerRun({
      showOwner: true,
      organizationName: "APC",
      noOwnerFrom: new Set(["AFM"]),
      noOwnerAdded: new Set(),
      fromFilters: [AFM],
      unchecked: new Set(),
      added: [AFM],
      spares: true,
    });
    expect(run.sheets[0]?.map((sticker) => sticker.ownerLine)).toEqual([
      null,
      "On loan from Dana R.",
      null,
      "On loan from Dana R.",
      null,
      "On loan from Dana R.",
      null,
      "On loan from Dana R.",
      null,
      "On loan from Dana R.",
    ]);
  });
});
