import {
  buildIssueFilters,
  type IssueFilterPatch,
} from "~/components/issues/view/issue-filters";
import {
  filterValueText,
  type ListFilterModel,
} from "~/components/list-view/types";
import { NO_PRINT_FILTERS } from "~/lib/issues/print/query";
import type { IssueViewResult, IssueViewState } from "~/lib/types";

export type PrintFilterOptions = Pick<
  IssueViewResult,
  | "machineOptions"
  | "people"
  | "myMachines"
  | "tagOptions"
  | "collectionOptions"
>;

/** A filter as the sheet header names it: "Severity: Major". */
export interface FilterPart {
  id: string;
  name: string;
  value: string;
}

/** Whether a filter narrows anything: a value chosen or a date set. */
function isSet(filter: ListFilterModel): boolean {
  if (filter.kind === "dateRange") {
    return filter.range.from !== null || filter.range.to !== null;
  }
  return filter.selected.length > 0;
}

/**
 * The print filters as the list's own controls (issues-list 9.4, 9.5), in
 * the list's order. A filter's Reset returns it to no filter, so a print
 * filter can be set wider than the list's own as well as narrower.
 */
export function printFilterModels({
  filters,
  options,
  signedIn,
  onChange,
}: {
  filters: IssueViewState;
  options: PrintFilterOptions;
  signedIn: boolean;
  onChange: (patch: IssueFilterPatch) => void;
}): ListFilterModel[] {
  const { primary, secondary } = buildIssueFilters({
    state: filters,
    defaults: NO_PRINT_FILTERS,
    machineOptions: options.machineOptions,
    people: options.people,
    tagOptions: options.tagOptions,
    collectionOptions: options.collectionOptions,
    myMachines: options.myMachines,
    signedIn,
    onChange,
  });
  return [...primary, ...secondary];
}

/** The filters that narrow the print, which show as entries (9.3). */
export function setFilterIds(models: readonly ListFilterModel[]): string[] {
  return models.filter(isSet).map((filter) => filter.id);
}

/**
 * The sheet header's filter line (issues-list 9.22): the print filters'
 * search, then every filter that narrows, in the list's order and words.
 */
export function printFilterParts(
  query: string,
  models: readonly ListFilterModel[]
): FilterPart[] {
  const parts = models.filter(isSet).map((filter) => ({
    id: filter.id,
    name: filter.label,
    value: filterValueText(filter),
  }));
  const search = query.trim();
  return search.length > 0
    ? [{ id: "q", name: "Search", value: `“${search}”` }, ...parts]
    : parts;
}
