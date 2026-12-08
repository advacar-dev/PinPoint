import { describe, expect, it } from "vitest";
import {
  buildStickerRun,
  paginateStickers,
  stickerRunCountLine,
  stickerRunMachines,
  STICKERS_PER_SHEET,
  type Sticker,
  type StickerMachine,
} from "./run";

function machine(initials: string): StickerMachine {
  return { initials, name: `Machine ${initials}`, ownerName: null };
}

const CC = machine("CC");
const GZ = machine("GZ");
const IJ = machine("IJ");
const TNG = machine("TNG");
const MM = machine("MM");
const TMNT = machine("TMNT");

const initialsOf = (stickers: readonly Sticker[]): string[] =>
  stickers.map((sticker) => sticker.machine.initials);

describe("stickerRunMachines (coin-door-stickers §3.6)", () => {
  it("lists From filters' checked machines, then Added by hand's in the order added", () => {
    expect(
      stickerRunMachines({
        fromFilters: [CC, GZ, IJ, TNG],
        unchecked: new Set(["TNG"]),
        added: [TMNT, MM],
      }).map((entry) => entry.initials)
    ).toEqual(["CC", "GZ", "IJ", "TMNT", "MM"]);
  });

  it("prints a machine in both lists once for each list", () => {
    expect(
      stickerRunMachines({
        fromFilters: [CC, GZ],
        unchecked: new Set(),
        added: [GZ],
      }).map((entry) => entry.initials)
    ).toEqual(["CC", "GZ", "GZ"]);
  });

  it("prints a machine once per list however often it appears in it", () => {
    expect(
      stickerRunMachines({
        fromFilters: [CC, CC],
        unchecked: new Set(),
        added: [MM, MM],
      }).map((entry) => entry.initials)
    ).toEqual(["CC", "MM"]);
  });

  it("leaves out an unchecked machine only from From filters", () => {
    expect(
      stickerRunMachines({
        fromFilters: [CC, GZ],
        unchecked: new Set(["GZ"]),
        added: [GZ],
      }).map((entry) => entry.initials)
    ).toEqual(["CC", "GZ"]);
  });
});

describe("buildStickerRun (coin-door-stickers §3.7)", () => {
  it("fills the last sheet with spares repeating the run in order", () => {
    const run = buildStickerRun({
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
