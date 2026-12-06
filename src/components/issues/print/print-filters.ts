import {
  buildIssueFilters,
  describeRange,
} from "~/components/issues/view/issue-filters";
import type {
  ListDateRange,
  ListFilterModel,
  ListOption,
  ListOptionsFilterModel,
} from "~/components/list-view/types";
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

/**
 * What a print filter reads when the list's own choice leaves it nothing to
 * match, as a saved print default made on another list can.
 */
const NO_MATCH = "None";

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
 * What a filter holds, in words: the host's label, such as one value's name,
 * Open, or On; else every chosen value's label; else "Any".
 */
export function filterValueText(filter: ListFilterModel): string {
  if (filter.kind === "dateRange") return filter.valueLabel ?? "Any";
  if (filter.selected.length === 0) return filter.valueLabel ?? "Any";
  const labels = [...(filter.shortcuts ?? []), ...filter.options];
  const labelOf = (value: string): string | undefined =>
    labels.find((option) => option.value === value)?.label;
  // The host's label wins, except the count it gives one value its options
  // no longer list.
  const known = filter.selected.every((value) => labelOf(value) !== undefined);
  if (filter.valueLabel !== null && (filter.selected.length > 1 || known)) {
    return filter.valueLabel;
  }
  return filter.selected.map((value) => labelOf(value) ?? value).join(", ");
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

/** The values the list itself chooses for a filter; empty when it sets none. */
function listValues(listState: IssueViewState, key: PrintFilterKey): string[] {
  const value = listState[key];
  return Array.isArray(value) ? value : [];
}

/**
 * Print filters seen through the list's own choice (issues-list 9.4): a
 * print filter on a field the list sets keeps only values within the list's
 * choice. `impossible` names the filters left with none, which match no
 * issue at all.
 */
function withinList(
  filters: PrintFilters,
  listState: IssueViewState
): { filters: PrintFilters; impossible: Set<string> } {
  const result: PrintFilters = { ...filters };
  const impossible = new Set<string>();
  for (const key of PRINT_FILTER_KEYS) {
    const value = filters[key];
    if (!Array.isArray(value)) continue;
    const own: readonly string[] = value;
    const allowed = new Set(listValues(listState, key));
    if (own.length === 0 || allowed.size === 0) continue;
    const within = own.filter((choice) => allowed.has(choice));
    if (within.length === 0) impossible.add(key);
    Object.assign(result, { [key]: within });
  }
  return { filters: result, impossible };
}

/** A filter offering only the values the list's own choice allows. */
function narrowOptions(
  filter: ListOptionsFilterModel,
  allowed: ReadonlySet<string>
): ListOptionsFilterModel {
  const shortcuts = (filter.shortcuts ?? []).flatMap(
    (shortcut): ListOption[] => {
      if (shortcut.values === undefined) {
        return allowed.has(shortcut.value) ? [shortcut] : [];
      }
      // A shortcut such as My machines stands for its values within the list.
      const values = shortcut.values.filter((value) => allowed.has(value));
      return values.length > 0 ? [{ ...shortcut, values }] : [];
    }
  );
  return {
    ...filter,
    options: filter.options.filter((option) => allowed.has(option.value)),
    shortcuts,
  };
}

/** Where two date ranges overlap; each end is the narrower of the two. */
function overlap(a: ListDateRange, b: ListDateRange): ListDateRange {
  const later = (x: string | null, y: string | null): string | null =>
    x === null ? y : y === null ? x : x > y ? x : y;
  const earlier = (x: string | null, y: string | null): string | null =>
    x === null ? y : y === null ? x : x < y ? x : y;
  return { from: later(a.from, b.from), to: earlier(a.to, b.to) };
}

/** A print filter as the sheet header names it, within the list's choice. */
function printPart(
  filter: ListFilterModel,
  listState: IssueViewState,
  impossible: ReadonlySet<string>
): FilterPart | null {
  const part = (value: string): FilterPart => ({
    id: filter.id,
    name: filter.label,
    value,
  });
  if (impossible.has(filter.id)) return part(NO_MATCH);
  if (!isSet(filter)) return null;
  if (filter.kind !== "dateRange") return part(filterValueText(filter));
  const listRange =
    filter.id === "created" || filter.id === "updated"
      ? listState[filter.id]
      : { from: null, to: null };
  const range = overlap(filter.range, listRange);
  if (range.from !== null && range.to !== null && range.from > range.to) {
    return part(NO_MATCH);
  }
  return part(describeRange(range) ?? "Any");
}

/**
 * Print filters as the list's own controls (issues-list 9.4, 9.5), each
 * starting open so a print filter only narrows. Any filter can be added,
 * one the list sets included; that one offers only values within the list's
 * own choice. `added` lists the filters the person has added, `addable` the
 * rest, and `parts` names the added ones that narrow, for the sheet header.
 */
export function printFilterModels({
  filters,
  options,
  signedIn,
  listState,
  onChange,
}: {
  filters: PrintFilters;
  options: PrintFilterOptions;
  signedIn: boolean;
  listState: IssueViewState;
  onChange: (patch: PrintFilters) => void;
}): {
  added: ListFilterModel[];
  addable: ListFilterModel[];
  parts: FilterPart[];
} {
  const open = openIssueViewState();
  const within = withinList(filters, listState);
  const models = allFilters(
    { ...open, ...within.filters },
    open,
    options,
    signedIn,
    onChange
  ).flatMap((filter): ListFilterModel[] => {
    const id = filter.id;
    if (!isPrintFilterKey(id)) return [];
    if (filter.kind === "dateRange") return [filter];
    const allowed = new Set(listValues(listState, id));
    const narrowed = allowed.size > 0 ? narrowOptions(filter, allowed) : filter;
    if (!within.impossible.has(id)) return [narrowed];
    // Nothing the list shows can match: say so, and let Reset clear it.
    return [{ ...narrowed, valueLabel: NO_MATCH, atPreset: false }];
  });
  const has = (id: string): boolean =>
    isPrintFilterKey(id) && filters[id] !== undefined;
  const added = models.filter((filter) => has(filter.id));
  return {
    added,
    addable: models.filter((filter) => !has(filter.id)),
    parts: added.flatMap((filter) => {
      const part = printPart(filter, listState, within.impossible);
      return part ? [part] : [];
    }),
  };
}

/**
 * The sheet header's filter line (issues-list 9.22): the list's filters in
 * order, each named once, with a print filter's narrower value in place of
 * the list's for the same field, then the print filters on other fields.
 */
export function sheetFilterParts(
  listParts: readonly FilterPart[],
  printParts: readonly FilterPart[]
): FilterPart[] {
  const listIds = new Set(listParts.map((part) => part.id));
  return [
    ...listParts.map(
      (part) => printParts.find((print) => print.id === part.id) ?? part
    ),
    ...printParts.filter((part) => !listIds.has(part.id)),
  ];
}

/**
 * A filter's value when the person adds it (9.4): empty, so it narrows
 * nothing until a value is chosen. Watching has one value, so it starts on.
 */
export function emptyPrintFilter(key: PrintFilterKey): PrintFilters {
  switch (key) {
    case "created":
      return { created: { from: null, to: null } };
    case "updated":
      return { updated: { from: null, to: null } };
    case "watching":
      return { watching: true };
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
