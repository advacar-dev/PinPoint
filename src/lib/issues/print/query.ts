/**
 * Print issues' address (issues-list §9). It opens with the list's own
 * query, which Cancel returns to unchanged (9.2), and adds the page's own
 * choices beside it:
 *
 * - `filters`: the print filters as an Issue View query, the list's own
 *   encoding, once the person changes them (9.3–9.5); until then the print
 *   filters are the list's own search and filters.
 * - `print`: the ordering and Include choices, as JSON (9.6–9.14); absent,
 *   the person's print defaults (9.15).
 */

import { ISSUE_VIEW_PRESET } from "~/lib/issues/view/config";
import { serializeIssueViewState } from "~/lib/issues/view/state";
import type { IssueViewState } from "~/lib/types";
import {
  canonical,
  PRINT_SETTINGS_PARAM,
  printSettingsFromParam,
  type PrintSettings,
} from "./settings";

/** The URL parameter that carries the print filters. */
export const PRINT_FILTERS_PARAM = "filters";

/**
 * List parameters print filters never use: a print covers every page in its
 * own order (9.1, 9.6).
 */
const IGNORED_LIST_PARAMS = [
  "sort",
  "dir",
  "page",
  "pageSize",
  "page_size",
  "view",
];

/**
 * Print filters with every filter and the search removed, Status and
 * Machine Presence included: every issue in the Surface's scope. What a
 * filter's Reset and × return it to, and what Add filter starts from.
 */
export const NO_PRINT_FILTERS: IssueViewState = {
  ...ISSUE_VIEW_PRESET,
  q: "",
  status: [],
  severity: [],
  priority: [],
  machine: [],
  assignee: [],
  presence: [],
  created: { from: null, to: null },
  updated: { from: null, to: null },
  frequency: [],
  owner: [],
  tag: [],
  collection: [],
  reporter: [],
  watching: false,
};

export interface IssuePrintQuery {
  /** The list's own query, page and `view` included, for Cancel (9.2). */
  listQuery: string;
  /** The print filters' query, once changed on this page; else null. */
  filtersQuery: string | null;
  /** The print filters as an Issue View query, sort and paging left out. */
  filterParams: URLSearchParams;
  /** The ordering and Include choices the address sets, or null. */
  settings: PrintSettings | null;
}

export function parseIssuePrintQuery(params: URLSearchParams): IssuePrintQuery {
  const list = new URLSearchParams(params);
  list.delete(PRINT_FILTERS_PARAM);
  list.delete(PRINT_SETTINGS_PARAM);
  const filtersQuery = params.get(PRINT_FILTERS_PARAM);
  const filterParams = new URLSearchParams(filtersQuery ?? list);
  for (const name of IGNORED_LIST_PARAMS) filterParams.delete(name);
  return {
    listQuery: list.toString(),
    filtersQuery,
    filterParams,
    settings: printSettingsFromParam(params.get(PRINT_SETTINGS_PARAM)),
  };
}

/** Print filters as the list encodes its own search and filters (7.1). */
export function printFiltersQuery(filters: IssueViewState): string {
  const params = serializeIssueViewState(filters);
  for (const name of IGNORED_LIST_PARAMS) params.delete(name);
  return params.toString();
}

/** The print page's query for its current choices, the list's query first. */
export function issuePrintQuery({
  listQuery,
  filtersQuery,
  settings,
}: {
  listQuery: string;
  filtersQuery: string | null;
  settings: PrintSettings;
}): string {
  const query = new URLSearchParams(listQuery);
  if (filtersQuery !== null) query.set(PRINT_FILTERS_PARAM, filtersQuery);
  query.set(PRINT_SETTINGS_PARAM, JSON.stringify(canonical(settings)));
  return query.toString();
}
