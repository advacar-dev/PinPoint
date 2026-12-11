import "server-only";

import { inArray } from "drizzle-orm";
import { getViewer } from "~/lib/auth/viewer";
import { issueFiltersFromState, type IssueFilters } from "~/lib/issues/filters";
import { loadIssueListPage } from "~/lib/issues/list-page";
import { getExistingPeople } from "~/lib/list-view/people";
import {
  ME_PERSON_ID,
  UNASSIGNED_PERSON_ID,
  type ListSearchParams,
} from "~/lib/list-view/url-state";
import {
  getMachineChoices,
  getOwnedMachineInitials,
} from "~/lib/machines/queries";
import { getPersonOptions } from "~/lib/users/queries";
import type {
  IssueViewPersonOption,
  IssueViewResult,
  IssueViewSavedState,
  IssueViewState,
} from "~/lib/types";
import { db, type DbTransaction } from "~/server/db";
import { machines } from "~/server/db/schema";
import { resolveMachineGroupFilters } from "~/lib/machine-groups/filters";
import type {
  CollectionFilterOption,
  TagFilterOption,
} from "~/lib/machine-groups/filter-values";
import { parseIssueViewState } from "./state";

/**
 * The machines among `initials` that exist, whatever their presence, with
 * their names.
 */
export async function existingMachines(
  tx: DbTransaction,
  initials: readonly string[]
): Promise<Map<string, string>> {
  if (initials.length === 0) return new Map();
  const rows = await tx
    .select({ initials: machines.initials, name: machines.name })
    .from(machines)
    .where(inArray(machines.initials, [...new Set(initials)]));
  return new Map(rows.map((row) => [row.initials, row.name]));
}

/**
 * Drops values that name nothing (list-views §9.3, §10.14): machines and
 * people that do not exist, `me` and Watching for an anonymous visitor
 * (issues-list §4.9). A machine or person outside a tab's scope stays
 * selected and matches nothing there (list-views §10.18).
 */
export async function validateIssueViewState(
  tx: DbTransaction,
  state: IssueViewState,
  viewerId: string | null
): Promise<{
  state: IssueViewState;
  machines: Map<string, string>;
  people: Map<string, string>;
  /** Initials of the machines Machine tag and Machine collection match. */
  machineGroup: string[] | null;
  tagOptions: TagFilterOption[];
  collectionOptions: CollectionFilterOption[];
}> {
  const [machineNames, people, groupFilters] = await Promise.all([
    existingMachines(tx, state.machine),
    getExistingPeople(tx, peopleIn(state), viewerId),
    // Tags that exist and Collections the viewer can open
    // (collections-and-tags 12.4, 12.5).
    resolveMachineGroupFilters(tx, state, viewerId),
  ]);
  return {
    state: {
      ...keepExisting(state, machineNames, people, viewerId),
      tag: groupFilters.tag.values,
      collection: groupFilters.collection.values,
    },
    machines: machineNames,
    people,
    machineGroup:
      groupFilters.machines?.map((machine) => machine.initials) ?? null,
    tagOptions: groupFilters.tag.options,
    collectionOptions: groupFilters.collection.options,
  };
}

/** Every person value a configuration holds. */
export function peopleIn(
  state: Pick<IssueViewState, "assignee" | "owner" | "reporter">
): string[] {
  return [...state.assignee, ...state.owner, ...state.reporter];
}

/**
 * `state` without the machines and people that do not exist. Reporter
 * offers no Unassigned (issues-list §4.10), so `unassigned` there is
 * dropped like any other value that names nothing (list-views §9.3).
 */
export function keepExisting<State extends IssueViewSavedState>(
  state: State,
  machineSet: ReadonlyMap<string, string>,
  people: ReadonlyMap<string, string>,
  viewerId: string | null
): State {
  const keepPeople = (values: readonly string[]): string[] =>
    values.filter((value) => people.has(value));
  return {
    ...state,
    machine: state.machine.filter((initials) => machineSet.has(initials)),
    assignee: keepPeople(state.assignee),
    owner: keepPeople(state.owner),
    reporter: keepPeople(state.reporter).filter(
      (value) => value !== UNASSIGNED_PERSON_ID
    ),
    watching: state.watching && viewerId !== null,
  };
}

/**
 * The query a URL runs for the current viewer, validated as the list
 * validates it, for Export (issues-list §5.4): the same issues, in the same
 * order, across every page.
 */
export async function issueFiltersForExport(
  searchParams: ListSearchParams,
  viewerId: string | null
): Promise<IssueFilters> {
  const { state, machineGroup } = await validateIssueViewState(
    db,
    parseIssueViewState(searchParams),
    viewerId
  );
  const {
    page: _page,
    pageSize: _pageSize,
    ...filters
  } = issueFiltersFromState(state, viewerId, machineGroup);
  return filters;
}

/** The Issue View parts that are not the page of rows (issues-list §4). */
type IssueViewOptions = Pick<
  IssueViewResult,
  | "machineOptions"
  | "people"
  | "tagOptions"
  | "collectionOptions"
  | "myMachines"
  | "signedIn"
>;

/**
 * Validates `searchParams` and loads the filter options, plus whatever
 * `loadListing` reads alongside them. The listing runs in parallel with the
 * option reads and supplies the people the filters offer.
 */
async function loadIssueViewFrame<
  Listing extends { people: IssueViewPersonOption[] },
>(
  {
    searchParams,
    scope,
  }: {
    searchParams: ListSearchParams;
    scope?: readonly string[] | undefined;
  },
  loadListing: (context: {
    state: IssueViewState;
    viewerId: string | null;
    isAdmin: boolean;
    machineGroup: string[] | null;
  }) => Promise<Listing>
): Promise<{
  listing: Listing;
  state: IssueViewState;
  options: IssueViewOptions;
  machineGroup: string[] | null;
}> {
  const viewer = await getViewer();
  const viewerId = viewer.userId ?? null;
  const {
    state: validated,
    machines: selectedMachines,
    people: selectedPeople,
    machineGroup,
    tagOptions,
    collectionOptions,
  } = await validateIssueViewState(
    db,
    parseIssueViewState(searchParams),
    viewerId
  );
  // Machine leaves out Removed machines unless Presence includes them; a
  // machine already selected stays listed (issues-list §4.5).
  const includeRemoved =
    validated.presence.length === 0 || validated.presence.includes("removed");
  const [listing, machineChoices, owned] = await Promise.all([
    loadListing({
      state: validated,
      viewerId,
      isAdmin: viewer.role === "admin", // permissions-audit-allow: SQL visibility flag for search, not a request gate
      machineGroup,
    }),
    getMachineChoices(db, {
      includeRemoved,
      keepInitials: validated.machine,
      ...(scope === undefined ? {} : { within: scope }),
    }),
    viewerId === null
      ? Promise.resolve([])
      : getOwnedMachineInitials(db, viewerId),
  ]);
  const machineOptions = machineChoices.map(({ initials, name }) => ({
    initials,
    name,
  }));
  // My machines offers only the machines the control lists on its own, so
  // a selected machine outside a tab's scope never joins it.
  const offered = new Set(machineOptions.map((option) => option.initials));
  // A selected machine outside the options, such as one outside a tab's
  // scope, still shows by name on the control.
  for (const [initials, name] of selectedMachines) {
    if (!machineOptions.some((option) => option.initials === initials)) {
      machineOptions.push({ initials, name });
    }
  }
  // Every person who exists, plus any selected person the list lacks.
  const people = [...listing.people];
  for (const [id, name] of selectedPeople) {
    if (id === ME_PERSON_ID || id === UNASSIGNED_PERSON_ID) continue;
    if (!people.some((person) => person.id === id)) {
      people.push({ id, name });
    }
  }

  return {
    listing,
    state: validated,
    options: {
      machineOptions,
      people,
      tagOptions,
      collectionOptions,
      myMachines: owned.filter((initials) => offered.has(initials)),
      signedIn: viewerId !== null,
    },
    machineGroup,
  };
}

/**
 * Loads Issue View for one Surface (issues-list §2): the current page, the
 * filtered total, the Summary Widget counts, the validated state, and the
 * filter options. `scope` is a Collection or Tag tab's machines; absent on
 * `/issues`.
 */
export async function loadIssueView(input: {
  searchParams: ListSearchParams;
  scope?: readonly string[] | undefined;
}): Promise<IssueViewResult> {
  const { listing, state, options } = await loadIssueViewFrame(
    input,
    ({ state: validated, viewerId, isAdmin, machineGroup }) =>
      loadIssueListPage(
        issueFiltersFromState(validated, viewerId, machineGroup),
        { isAdmin, scopeMachineInitials: input.scope }
      )
  );
  return {
    rows: listing.issuesList,
    totalCount: listing.totalCount,
    summary: listing.summary,
    state: { ...state, page: listing.page },
    ...options,
  };
}

/**
 * The filter options and validated state of Issue View without a page of
 * rows, plus the machines its Machine tag and Machine collection filters
 * match, for a caller that queries the issues itself, such as Print options
 * (issues-list 9.2). It reads no page, count, or Summary Widget. `alongside`
 * runs with the option reads, once the state is validated, so the caller's
 * own issue query does not wait for them.
 */
export async function loadIssueViewOptions<T>(
  input: {
    searchParams: ListSearchParams;
    scope?: readonly string[] | undefined;
  },
  alongside: (context: {
    state: IssueViewState;
    viewerId: string | null;
    isAdmin: boolean;
    machineGroup: string[] | null;
  }) => Promise<T>
): Promise<{
  state: IssueViewState;
  options: IssueViewOptions;
  machineGroup: string[] | null;
  alongside: T;
}> {
  const { listing, state, options, machineGroup } = await loadIssueViewFrame(
    input,
    async (context) => {
      const [people, result] = await Promise.all([
        getPersonOptions(),
        alongside(context),
      ]);
      return { people, alongside: result };
    }
  );
  return { state, options, machineGroup, alongside: listing.alongside };
}
