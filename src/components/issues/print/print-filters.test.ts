import { describe, expect, it, vi } from "vitest";
import {
  filterValueText,
  type ListFilterModel,
} from "~/components/list-view/types";
import { NO_PRINT_FILTERS } from "~/lib/issues/print/query";
import { ISSUE_VIEW_PRESET } from "~/lib/issues/view/config";
import type { IssueViewState } from "~/lib/types";
import {
  printFilterModels,
  printFilterParts,
  setFilterIds,
  type PrintFilterOptions,
} from "./print-filters";

const COLLECTION = "b66a47cb-4770-4bca-b40e-8c3f010fdb69";

const options: PrintFilterOptions = {
  machineOptions: [
    { initials: "AFM", name: "Attack from Mars" },
    { initials: "MM", name: "Medieval Madness" },
  ],
  people: [],
  myMachines: ["AFM"],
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
  filters: IssueViewState,
  onChange: Parameters<typeof printFilterModels>[0]["onChange"] = vi.fn()
): ListFilterModel[] {
  return printFilterModels({ filters, options, signedIn: true, onChange });
}

function header(filters: IssueViewState): string[] {
  return printFilterParts(filters.q, models(filters)).map(
    (part) => `${part.name}: ${part.value}`
  );
}

function find(list: readonly ListFilterModel[], id: string): ListFilterModel {
  const found = list.find((filter) => filter.id === id);
  if (!found) throw new Error(`no ${id} filter`);
  return found;
}

describe("print filters (issues-list 9.3–9.5, 9.22)", () => {
  it("9.3: shows the list's own filters as entries, Status and Presence included", () => {
    expect(
      setFilterIds(models({ ...ISSUE_VIEW_PRESET, severity: ["major"] }))
    ).toEqual(["status", "severity", "presence"]);
    expect(setFilterIds(models(NO_PRINT_FILTERS))).toEqual([]);
  });

  it("9.5: offers every value of a filter the list sets, so a print filter can widen the list's", () => {
    const status = find(models(ISSUE_VIEW_PRESET), "status");
    if (status.kind === "dateRange") throw new Error("status");
    expect(status.options.map((option) => option.value)).toContain("fixed");
  });

  it("9.5: a filter's Reset removes it, rather than returning it to the list's preset", () => {
    const onChange = vi.fn();
    find(models(ISSUE_VIEW_PRESET, onChange), "status").onReset();
    expect(onChange).toHaveBeenCalledWith({ status: [] });
  });

  it("9.22: names the print filters' search and every filter that narrows, in words", () => {
    expect(
      header({
        ...ISSUE_VIEW_PRESET,
        q: " ramp ",
        severity: ["major", "unplayable"],
        tag: ["color-dmd"],
        collection: [COLLECTION],
      })
    ).toEqual([
      "Search: “ramp”",
      "Status: Open",
      "Severity: Major, Unplayable",
      "Machine presence: On the Floor",
      "Machine tag: Color DMD",
      "Machine collection: Tournament Bank",
    ]);
  });

  it("9.22: names nothing for a filter at Any, and nothing at all with every filter removed", () => {
    expect(header(NO_PRINT_FILTERS)).toEqual([]);
  });

  it("names a value its options no longer list by the value itself", () => {
    const machine = find(
      models({ ...NO_PRINT_FILTERS, machine: ["GONE"] }),
      "machine"
    );
    expect(filterValueText(machine)).toBe("GONE");
  });
});
