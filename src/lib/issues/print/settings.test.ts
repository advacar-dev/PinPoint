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
    const settings: PrintSettings = { ...PRINT_DEFAULTS, splitBy: "status" };
    expect(printSettingsFromParam(JSON.stringify(settings))).toEqual(settings);
  });

  it("rejects settings it cannot use, such as a stored value from before an options change", () => {
    expect(
      parsePrintSettings({ ...PRINT_DEFAULTS, groupBy: "color" })
    ).toBeNull();
    expect(printSettingsFromParam("not json")).toBeNull();
    expect(printSettingsFromParam(null)).toBeNull();
  });

  it("9.16: ignores the print filters a stored print default still holds", () => {
    const stored = {
      ...PRINT_DEFAULTS,
      groupBy: "severity",
      filters: { severity: ["major"], collection: ["not-an-id"] },
    };
    expect(parsePrintSettings(stored)).toEqual({
      ...PRINT_DEFAULTS,
      groupBy: "severity",
    });
  });

  it("compares and stores only the ordering and Include choices", () => {
    const withExtra = { ...PRINT_DEFAULTS, filters: { severity: ["major"] } };
    expect(canonical(withExtra)).toEqual(PRINT_DEFAULTS);
    expect(samePrintSettings(withExtra, PRINT_DEFAULTS)).toBe(true);
    expect(
      samePrintSettings(PRINT_DEFAULTS, { ...PRINT_DEFAULTS, notes: false })
    ).toBe(false);
  });
});
