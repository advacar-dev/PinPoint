import { describe, expect, it } from "vitest";
import {
  canonical,
  parsePrintSettings,
  PRINT_DEFAULTS,
  printSettingsFromParam,
  samePrintSettings,
  type PrintSettings,
} from "./settings";

describe("print settings (issues-list 9.15–9.17)", () => {
  it("round-trips through the print page's address", () => {
    const settings = {
      ...PRINT_DEFAULTS,
      splitBy: "status" as const,
      filters: { severity: ["major" as const] },
    };
    expect(printSettingsFromParam(JSON.stringify(settings))).toEqual(settings);
  });

  it("rejects settings it cannot use, such as a stored value from before an options change", () => {
    expect(
      parsePrintSettings({ ...PRINT_DEFAULTS, groupBy: "color" })
    ).toBeNull();
    expect(printSettingsFromParam("not json")).toBeNull();
    expect(printSettingsFromParam(null)).toBeNull();
  });

  it("keeps only the filters a person added", () => {
    const parsed = parsePrintSettings({
      ...PRINT_DEFAULTS,
      filters: { priority: ["high"] },
    });
    expect(parsed?.filters).toEqual({ priority: ["high"] });
    expect(Object.keys(parsed?.filters ?? {})).toEqual(["priority"]);
  });

  it("keeps Machine tag and Machine collection print filters, and only well-formed Collection ids", () => {
    const collection = "b66a47cb-4770-4bca-b40e-8c3f010fdb69";
    const parsed = parsePrintSettings({
      ...PRINT_DEFAULTS,
      filters: { tag: ["color-dmd"], collection: [collection] },
    });
    expect(parsed?.filters).toEqual({
      tag: ["color-dmd"],
      collection: [collection],
    });
    expect(
      parsePrintSettings({
        ...PRINT_DEFAULTS,
        filters: { collection: ["not-an-id"] },
      })
    ).toBeNull();
  });

  it("compares settings however their filter values were chosen", () => {
    const a = {
      ...PRINT_DEFAULTS,
      filters: { severity: ["major" as const, "minor" as const] },
    };
    const b = {
      ...PRINT_DEFAULTS,
      filters: { severity: ["minor" as const, "major" as const] },
    };
    expect(samePrintSettings(a, b)).toBe(true);
    expect(canonical(b).filters).toEqual({ severity: ["major", "minor"] });
    expect(samePrintSettings(a, { ...a, notes: false })).toBe(false);
  });

  it("compares only the filters that narrow something (9.17, 9.32)", () => {
    const empty: PrintSettings = {
      ...PRINT_DEFAULTS,
      filters: {
        machine: [],
        created: { from: null, to: null },
        watching: false,
      },
    };
    expect(canonical(empty).filters).toEqual({});
    expect(samePrintSettings(empty, PRINT_DEFAULTS)).toBe(true);

    const narrowing: PrintSettings = {
      ...PRINT_DEFAULTS,
      filters: {
        machine: [],
        created: { from: "2026-01-01", to: null },
        watching: true,
      },
    };
    expect(canonical(narrowing).filters).toEqual({
      created: { from: "2026-01-01", to: null },
      watching: true,
    });
    expect(samePrintSettings(narrowing, PRINT_DEFAULTS)).toBe(false);
  });
});
