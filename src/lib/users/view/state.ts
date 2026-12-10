/**
 * User View URL state (spec users-list.md §9, list-views §9): parsing,
 * validation, and the canonical form relative to the Page Preset.
 */

import {
  canonicalFilterValues,
  parsePageSize,
  positiveInteger,
  storedStateParams,
  type ListSearchParams,
} from "~/lib/list-view/url-state";
import {
  USER_VIEW_MACHINES_VALUES,
  USER_VIEW_SORT_FIELDS,
  USER_VIEW_STATUS_VALUES,
  type UserViewSavedState,
  type UserViewSortDirection,
  type UserViewSortField,
  type UserViewState,
} from "~/lib/types";
import { USER_ROLE_ORDER, USER_VIEW_PRESET, USER_VIEW_SORTS } from "./config";

export function isUserViewSortField(
  value: string | null
): value is UserViewSortField {
  return (
    value !== null && USER_VIEW_SORT_FIELDS.some((field) => field === value)
  );
}

function parseSort(searchParams: ListSearchParams): {
  sort: UserViewSortField;
  dir: UserViewSortDirection;
} {
  const defaults = USER_VIEW_PRESET;
  const requested = searchParams.get("sort");
  const sort = isUserViewSortField(requested) ? requested : defaults.sort;
  const requestedDirection = searchParams.get("dir");
  const dir: UserViewSortDirection =
    requestedDirection === "asc" || requestedDirection === "desc"
      ? requestedDirection
      : sort === defaults.sort
        ? defaults.dir
        : USER_VIEW_SORTS[sort].preferredDirection;
  return { sort, dir };
}

function listParam(searchParams: ListSearchParams, name: string): string[] {
  return searchParams.get(name)?.split(",") ?? [];
}

/**
 * Parses a User View URL (users-list §9). Invalid values are ignored
 * (list-views §9.3).
 */
export function parseUserViewState(
  searchParams: ListSearchParams
): UserViewState {
  const defaults = USER_VIEW_PRESET;
  return {
    q: searchParams.get("q")?.trim() ?? defaults.q,
    role: canonicalFilterValues(
      listParam(searchParams, "role"),
      USER_ROLE_ORDER
    ),
    status: canonicalFilterValues(
      listParam(searchParams, "status"),
      USER_VIEW_STATUS_VALUES
    ),
    machines: canonicalFilterValues(
      listParam(searchParams, "machines"),
      USER_VIEW_MACHINES_VALUES
    ),
    ...parseSort(searchParams),
    page: positiveInteger(searchParams.get("page"), defaults.page),
    pageSize: parsePageSize(searchParams.get("pageSize"), defaults.pageSize),
  };
}

/**
 * Serializes view state relative to the Page Preset (list-views §9.3,
 * §9.5). `view` is the validated `view` reference (§9.6), appended last.
 */
export function serializeUserViewState(
  state: UserViewState,
  view: string | null = null
): URLSearchParams {
  const defaults = USER_VIEW_PRESET;
  const params = new URLSearchParams();
  const set = (name: string, value: string | null): void => {
    if (value !== null) params.set(name, value);
  };
  const list = (name: string, values: readonly string[]): void =>
    set(name, values.length > 0 ? values.join(",") : null);

  set("q", state.q === defaults.q ? null : state.q);
  list("role", state.role);
  list("status", state.status);
  list("machines", state.machines);
  if (state.sort !== defaults.sort || state.dir !== defaults.dir) {
    params.set("sort", state.sort);
    params.set("dir", state.dir);
  }
  set("page", state.page === defaults.page ? null : String(state.page));
  set(
    "pageSize",
    state.pageSize === defaults.pageSize ? null : String(state.pageSize)
  );
  set("view", view);
  return params;
}

/** Parameters that carry view configuration (list-views §10.10). */
const USER_VIEW_CONFIGURATION_PARAMS = [
  "q",
  "role",
  "status",
  "machines",
  "sort",
  "dir",
  "pageSize",
  "view",
] as const;

/** Whether a URL carries view configuration other than `page`. */
export function hasUserViewConfiguration(
  searchParams: ListSearchParams
): boolean {
  return USER_VIEW_CONFIGURATION_PARAMS.some(
    (name) => searchParams.get(name) !== null
  );
}

/** The configuration a Saved View stores: everything but the page (§10.2). */
export function toUserViewSavedState(state: UserViewState): UserViewSavedState {
  const { page: _page, ...saved } = state;
  return saved;
}

/** A stored configuration at `page`. */
export function userViewStateAt(
  saved: UserViewSavedState,
  page: number
): UserViewState {
  return { ...saved, page };
}

/**
 * A Built-in View applied to the current configuration (list-views §1): its
 * search, filters, and sorting at the page size already showing.
 */
export function applyUserBuiltInView(
  view: { state: UserViewSavedState },
  current: UserViewSavedState
): UserViewSavedState {
  return { ...view.state, pageSize: current.pageSize };
}

/** The keys of a stored configuration that are also URL parameters. */
const SAVED_KEYS = [
  "q",
  "role",
  "status",
  "machines",
  "sort",
  "dir",
  "pageSize",
] as const satisfies readonly (keyof UserViewSavedState)[];

/**
 * Validates a configuration to store, or one read back from storage, exactly
 * as URL parameters are validated (list-views §9.3, §10.14).
 */
export function normalizeUserViewSavedState(
  stored: unknown
): UserViewSavedState {
  return toUserViewSavedState(
    parseUserViewState(storedStateParams(stored, SAVED_KEYS))
  );
}
