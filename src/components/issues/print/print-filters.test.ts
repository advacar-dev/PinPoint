import { describe, expect, it, vi } from "vitest";
import { ISSUE_VIEW_PRESET } from "~/lib/issues/view/config";
import {
  emptyPrintFilter,
  filterValueText,
  listFilterIds,
  listFilterParts,
  printFilterModels,
  printFilterParts,
  type PrintFilterOptions,
} from "./print-filters";

const COLLECTION = "b66a47cb-4770-4bca-b40e-8c3f010fdb69";

const options: PrintFilterOptions = {
  machineOptions: [],
  people: [],
  myMachines: [],
  tagOptions: [
    {
      value: "color-dmd",
      label: "Color DMD",
      group: "features",
      groupLabel: "Features",
    },
  ],
  collectionOptions: [{ id: COLLECTION, name: "Tournament Bank" }],
};

describe("print filters (issues-list 9.3–9.5)", () => {
  it("shows the list's own filters read-only, in words", () => {
    const parts = listFilterParts(
      { ...ISSUE_VIEW_PRESET, severity: ["major", "unplayable"], q: "ramp" },
      options,
      true
    );
    expect(parts.map((part) => `${part.name}: ${part.value}`)).toEqual([
      "Search: “ramp”",
      "Status: Open",
      "Severity: Major, Unplayable",
      "Machine presence: On the Floor",
    ]);
  });

  it("does not offer a filter the list already sets", () => {
    const listIds = listFilterIds(
      listFilterParts(ISSUE_VIEW_PRESET, options, true)
    );
    const { added, addable } = printFilterModels({
      filters: {},
      options,
      signedIn: true,
      listIds,
      onChange: vi.fn(),
    });
    expect(added).toEqual([]);
    expect(addable.map((filter) => filter.id)).not.toContain("status");
    expect(addable.map((filter) => filter.id)).toContain("severity");
  });

  it("starts an added filter open, so it narrows nothing until a value is chosen", () => {
    const onChange = vi.fn();
    const { added } = printFilterModels({
      filters: emptyPrintFilter("severity"),
      options,
      signedIn: true,
      listIds: new Set(),
      onChange,
    });
    const [severity] = added;
    expect(severity?.id).toBe("severity");
    if (!severity) return;
    expect(filterValueText(severity)).toBe("Any");
    expect(printFilterParts(added)).toEqual([]);
    if (severity.kind !== "dateRange") severity.onChange(["major"]);
    expect(onChange).toHaveBeenCalledWith({ severity: ["major"] });
  });

  it("offers Machine tag and Machine collection, and names their values (collections-and-tags §12)", () => {
    const listIds = listFilterIds(
      listFilterParts(
        { ...ISSUE_VIEW_PRESET, collection: [COLLECTION] },
        options,
        true
      )
    );
    const { added, addable } = printFilterModels({
      filters: { tag: ["color-dmd"] },
      options,
      signedIn: true,
      listIds,
      onChange: vi.fn(),
    });
    expect(printFilterParts(added)).toEqual([
      { id: "tag", name: "Machine tag", value: "Color DMD" },
    ]);
    expect(addable.map((filter) => filter.id)).not.toContain("collection");
    expect(
      listFilterParts(
        { ...ISSUE_VIEW_PRESET, collection: [COLLECTION] },
        options,
        true
      )
    ).toContainEqual({
      id: "collection",
      name: "Machine collection",
      value: "Tournament Bank",
    });
  });
});
