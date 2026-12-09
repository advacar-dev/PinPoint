import { describe, expect, it, vi } from "vitest";
import { describeRange } from "~/components/issues/view/issue-filters";
import {
  filterValueText,
  type ListFilterModel,
} from "~/components/list-view/types";
import { OPEN_STATUSES } from "~/lib/issues/status";
import { ISSUE_VIEW_PRESET } from "~/lib/issues/view/config";
import type { PrintFilters } from "~/lib/issues/print/settings";
import type { IssueViewState } from "~/lib/types";
import {
  emptyPrintFilter,
  listFilterParts,
  printFilterModels,
  sheetFilterParts,
  type PrintFilterOptions,
} from "./print-filters";

const COLLECTION = "b66a47cb-4770-4bca-b40e-8c3f010fdb69";

const options: PrintFilterOptions = {
  machineOptions: [
    { initials: "AFM", name: "Attack from Mars" },
    { initials: "MM", name: "Medieval Madness" },
    { initials: "TZ", name: "Twilight Zone" },
  ],
  people: [],
  myMachines: ["AFM", "TZ"],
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

function models(
  filters: PrintFilters,
  listState: IssueViewState = ISSUE_VIEW_PRESET,
  onChange: (patch: PrintFilters) => void = vi.fn()
): ReturnType<typeof printFilterModels> {
  return printFilterModels({
    filters,
    options,
    signedIn: true,
    listState,
    onChange,
  });
}

function find(
  list: readonly ListFilterModel[],
  id: string
): ListFilterModel | undefined {
  return list.find((filter) => filter.id === id);
}

function optionValues(filter: ListFilterModel | undefined): string[] {
  if (!filter || filter.kind === "dateRange") return [];
  return filter.options.map((option) => option.value);
}

function header(listState: IssueViewState, filters: PrintFilters): string[] {
  const listParts = listFilterParts(listState, options, true);
  return sheetFilterParts(listParts, models(filters, listState).parts).map(
    (part) => `${part.name}: ${part.value}`
  );
}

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

  it("offers a filter the list sets, with only values within the list's choice", () => {
    const { added, addable } = models({});
    expect(added).toEqual([]);
    expect(optionValues(find(addable, "status")).sort()).toEqual(
      [...OPEN_STATUSES].sort()
    );
    expect(optionValues(find(addable, "presence"))).toEqual(["on_the_floor"]);
    // A filter the list leaves open offers every value.
    expect(optionValues(find(addable, "severity"))).toEqual([
      "cosmetic",
      "minor",
      "major",
      "unplayable",
    ]);
  });

  it("narrows a shortcut to its values within the list's choice", () => {
    const { addable } = models(
      {},
      { ...ISSUE_VIEW_PRESET, machine: ["AFM", "MM"] }
    );
    const machine = find(addable, "machine");
    if (!machine || machine.kind === "dateRange") throw new Error("machine");
    expect(machine.options.map((option) => option.value)).toEqual([
      "AFM",
      "MM",
    ]);
    expect(machine.shortcuts).toEqual([
      { value: "my-machines", label: "My machines", values: ["AFM"] },
    ]);
  });

  it("starts an added filter open, so it narrows nothing until a value is chosen", () => {
    const onChange = vi.fn();
    const { added, parts } = models(
      emptyPrintFilter("severity"),
      ISSUE_VIEW_PRESET,
      onChange
    );
    const severity = find(added, "severity");
    if (!severity || severity.kind === "dateRange") throw new Error("severity");
    expect(filterValueText(severity)).toBe("Any");
    expect(parts).toEqual([]);
    expect(header(ISSUE_VIEW_PRESET, emptyPrintFilter("severity"))).toEqual(
      header(ISSUE_VIEW_PRESET, {})
    );
    severity.onChange(["major"]);
    expect(onChange).toHaveBeenCalledWith({ severity: ["major"] });
  });

  it("adds Watching on, reading On", () => {
    expect(emptyPrintFilter("watching")).toEqual({ watching: true });
    const { added, parts } = models(emptyPrintFilter("watching"));
    const watching = find(added, "watching");
    if (!watching) throw new Error("watching");
    expect(filterValueText(watching)).toBe("On");
    expect(parts).toEqual([{ id: "watching", name: "Watching", value: "On" }]);
  });

  it("names a list-set field once in the sheet header, with the print filter's narrower value", () => {
    const lines = header(ISSUE_VIEW_PRESET, { status: ["new"] });
    expect(lines).toEqual(["Status: New", "Machine presence: On the Floor"]);
  });

  it("keeps the list's value when a saved print filter is wider than the list's choice", () => {
    const list = { ...ISSUE_VIEW_PRESET, severity: ["major" as const] };
    const filters: PrintFilters = { severity: ["major", "unplayable"] };
    const severity = find(models(filters, list).added, "severity");
    if (!severity || severity.kind === "dateRange") throw new Error("severity");
    expect(severity.selected).toEqual(["major"]);
    const lines = header(list, filters);
    expect(lines.filter((line) => line.startsWith("Severity"))).toEqual([
      "Severity: Major",
    ]);
    expect(new Set(lines.map((line) => line.split(":")[0])).size).toBe(
      lines.length
    );
  });

  it("says None when a print filter leaves nothing within the list's choice", () => {
    const list = { ...ISSUE_VIEW_PRESET, severity: ["major" as const] };
    const filters: PrintFilters = { severity: ["unplayable"] };
    const severity = find(models(filters, list).added, "severity");
    if (!severity || severity.kind === "dateRange") throw new Error("severity");
    expect(filterValueText(severity)).toBe("None");
    // Reset clears it, though it shows nothing selected.
    expect(severity.atPreset).toBe(false);
    expect(header(list, filters)).toContain("Severity: None");
  });

  it("names where a print date range overlaps the list's", () => {
    const list: IssueViewState = {
      ...ISSUE_VIEW_PRESET,
      created: { from: "2026-01-01", to: null },
    };
    const lines = header(list, {
      created: { from: "2025-12-01", to: "2026-02-01" },
    });
    expect(lines.filter((line) => line.startsWith("Created"))).toEqual([
      `Created: ${describeRange({ from: "2026-01-01", to: "2026-02-01" }) ?? ""}`,
    ]);
  });

  it("offers Machine tag and Machine collection, and names their values (collections-and-tags §12)", () => {
    const list = { ...ISSUE_VIEW_PRESET, collection: [COLLECTION] };
    const { addable, parts } = models({ tag: ["color-dmd"] }, list);
    expect(parts).toEqual([
      { id: "tag", name: "Machine tag", value: "Color DMD" },
    ]);
    expect(optionValues(find(addable, "collection"))).toEqual([COLLECTION]);
    expect(listFilterParts(list, options, true)).toContainEqual({
      id: "collection",
      name: "Machine collection",
      value: "Tournament Bank",
    });
  });

  it("names a value its options no longer list by the value itself", () => {
    const { added } = models({ machine: ["GONE"] });
    const machine = find(added, "machine");
    if (!machine) throw new Error("machine");
    expect(filterValueText(machine)).toBe("GONE");
  });
});
