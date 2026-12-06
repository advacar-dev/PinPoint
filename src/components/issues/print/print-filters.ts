import { buildIssueFilters } from "~/components/issues/view/issue-filters";
import type { ListFilterModel } from "~/components/list-view/types";
import {
  openIssueViewState,
  PRINT_FILTER_KEYS,
  type PrintFilterKey,
  type PrintFilters,
} from "~/lib/issues/print/settings";
import type { IssueViewResult, IssueViewState } from "~/lib/types";

export type PrintFilterOptions = Pick<
  IssueViewResult,
  | "machineOptions"
  | "people"
  | "myMachines"
  | "tagOptions"
  | "collectionOptions"
>;

/** A filter as the panel and the sheet header show it: "Severity: Major". */
export interface FilterPart {
  id: string;
  name: string;
  value: string;
}

function isPrintFilterKey(id: string): id is PrintFilterKey {
  return PRINT_FILTER_KEYS.some((key) => key === id);
}

/** Whether a filter narrows anything: a value chosen or a date set. */
function isSet(filter: ListFilterModel): boolean {
  if (filter.kind === "dateRange") {
    return filter.range.from !== null || filter.range.to !== null;
  }
  return filter.selected.length > 0;
}

/**
 * What a filter holds, in words: the host's label for one value or a named
 * set such as Open, else every chosen value's label, else "Any".
 */
export function filterValueText(filter: ListFilterModel): string {
  if (filter.kind === "dateRange") return filter.valueLabel ?? "Any";
  if (filter.valueLabel !== null && filter.selected.length !== 1) {
    return filter.valueLabel;
  }
  if (filter.selected.length === 0) return "Any";
  const labels = [...(filter.shortcuts ?? []), ...filter.options];
  return filter.selected
    .map(
      (value) => labels.find((option) => option.value === value)?.label ?? value
    )
    .join(", ");
}

function allFilters(
  state: IssueViewState,
  defaults: IssueViewState,
  options: PrintFilterOptions,
  signedIn: boolean,
  onChange: (patch: PrintFilters) => void
): ListFilterModel[] {
  const { primary, secondary } = buildIssueFilters({
    state,
    defaults,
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

/**
 * The list's own filters, read-only (issues-list 9.3): every filter its
 * View Configuration sets, plus its search.
 */
export function listFilterParts(
  listState: IssueViewState,
  options: PrintFilterOptions,
  signedIn: boolean
): FilterPart[] {
  const parts = allFilters(listState, listState, options, signedIn, () => {
    // Read-only.
  })
    .filter(isSet)
    .map((filter) => ({
      id: filter.id,
      name: filter.label,
      value: filterValueText(filter),
    }));
  const query = listState.q.trim();
  return query.length > 0
    ? [{ id: "q", name: "Search", value: `“${query}”` }, ...parts]
    : parts;
}

/** Which filters the list itself sets, which print filters do not offer. */
export function listFilterIds(parts: readonly FilterPart[]): Set<string> {
  return new Set(parts.map((part) => part.id));
}

/**
 * Print filters as the list's own controls (issues-list 9.5), each starting
 * open so a print filter only narrows. `added` lists the filters the person
 * has added; `addable` the rest, minus any the list already sets.
 */
export function printFilterModels({
  filters,
  options,
  signedIn,
  listIds,
  onChange,
}: {
  filters: PrintFilters;
  options: PrintFilterOptions;
  signedIn: boolean;
  listIds: ReadonlySet<string>;
  onChange: (patch: PrintFilters) => void;
}): { added: ListFilterModel[]; addable: ListFilterModel[] } {
  const open = openIssueViewState();
  const models = allFilters(
    { ...open, ...filters },
    open,
    options,
    signedIn,
    onChange
  ).filter((filter) => isPrintFilterKey(filter.id));
  const has = (id: string): boolean =>
    isPrintFilterKey(id) && filters[id] !== undefined;
  return {
    added: models.filter((filter) => has(filter.id)),
    addable: models.filter(
      (filter) => !has(filter.id) && !listIds.has(filter.id)
    ),
  };
}

/** The print filters that narrow anything, for the sheet header (9.22). */
export function printFilterParts(
  added: readonly ListFilterModel[]
): FilterPart[] {
  return added.filter(isSet).map((filter) => ({
    id: filter.id,
    name: filter.label,
    value: filterValueText(filter),
  }));
}

/** A filter's empty value, for when the person adds it (9.4). */
export function emptyPrintFilter(key: PrintFilterKey): PrintFilters {
  switch (key) {
    case "created":
      return { created: { from: null, to: null } };
    case "updated":
      return { updated: { from: null, to: null } };
    case "watching":
      return { watching: false };
    case "machine":
      return { machine: [] };
    case "status":
      return { status: [] };
    case "severity":
      return { severity: [] };
    case "assignee":
      return { assignee: [] };
    case "priority":
      return { priority: [] };
    case "presence":
      return { presence: [] };
    case "frequency":
      return { frequency: [] };
    case "owner":
      return { owner: [] };
    case "tag":
      return { tag: [] };
    case "collection":
      return { collection: [] };
    case "reporter":
      return { reporter: [] };
  }
}
