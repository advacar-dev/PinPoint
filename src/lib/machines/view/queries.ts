import "server-only";

import { cache } from "react";
import { and, desc, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { db, type DbTransaction } from "~/server/db";
import {
  collectionMachines,
  issues,
  machines,
  machineTags,
  timelineEvents,
} from "~/server/db/schema";
import { CLOSED_STATUSES } from "~/lib/issues/status";
import type {
  MachineViewHealth,
  MachineViewPresetId,
  MachineViewResult,
  MachineViewRow,
  MachineViewScope,
  MachineViewState,
} from "~/lib/types";
import type { TimelineTag } from "~/lib/timeline/machine-tags";
import { getCurrentManufacturer } from "~/lib/machines/manufacturer";
import { getTag } from "~/lib/tags/tags";
import { isTagTypeId } from "~/lib/tags/types";
import { getViewer } from "~/lib/auth/viewer";
import {
  getMachineViewPreset,
  ME_OWNER_ID,
  planMachineViewDependencies,
  UNASSIGNED_OWNER_ID,
  UNASSIGNED_OWNER_NAME,
} from "./config";
import {
  applyMachineViewState,
  healthFromSeverityCounts,
  summarizeMachineView,
  type MachineViewCandidate,
} from "./model";
import { getExistingPeople } from "~/lib/list-view/people";
import {
  resolveMachineGroupFilters,
  type MachineGroupFilterResolution,
} from "~/lib/machine-groups/filters";
import { parseMachineViewState } from "./state";
import type { MachineExportRow } from "./export";

export const MACHINE_VIEW_SERVICE_TAGS = [
  "maintenance",
  "adjustment",
  "parts",
  "upgrade",
  "cleaning",
  "inspection",
] as const satisfies readonly TimelineTag[];

export interface LoadMachineViewArgs {
  scope: MachineViewScope;
  preset: MachineViewPresetId;
  searchParams: URLSearchParams;
  /** Include `matchingIds` in the result. */
  withMatchingIds?: boolean;
}

export interface LoadMachineViewFromDatabaseArgs extends LoadMachineViewArgs {
  /** The signed-in viewer the Owner `me` value resolves to, or null. */
  viewerId: string | null;
}

interface MachineViewBaseRow {
  id: string;
  initials: string;
  title: string;
  presence: MachineViewCandidate["presence"];
  createdAt: Date;
  ownerId: string | null;
  ownerName: string;
  manufacturer: string;
  /** False when `manufacturer` is only the "Unknown" placeholder. */
  hasManufacturer: boolean;
  year: number | null;
  canonicalModelName: string;
  legacyModelName: string;
}

async function machineIdsForScope(
  tx: DbTransaction,
  scope: MachineViewScope
): Promise<string[] | null> {
  // Tag membership is derived, so the tag's own rule picks the machines before
  // any filter or search runs; a filter can only narrow it (spec 7.2).
  if (scope.kind === "tag") {
    const tag = await getTag(tx, scope.tagType, scope.slug);
    return tag?.machines.map((machine) => machine.id) ?? [];
  }
  if (scope.kind === "handTag") {
    const rows = await tx
      .select({ machineId: machineTags.machineId })
      .from(machineTags)
      .where(eq(machineTags.tagId, scope.tagId));
    return rows.map((row) => row.machineId);
  }
  if (scope.kind !== "collection") return null;
  if (scope.machineIds !== undefined) return [...scope.machineIds];
  const rows = await tx
    .select({ machineId: collectionMachines.machineId })
    .from(collectionMachines)
    .where(eq(collectionMachines.collectionId, scope.collectionId));
  return rows.map((row) => row.machineId);
}

export async function getMachineViewBaseRows(
  tx: DbTransaction,
  scope: MachineViewScope
): Promise<MachineViewBaseRow[]> {
  const scopedMachineIds = await machineIdsForScope(tx, scope);
  if (scopedMachineIds?.length === 0) return [];
  const where =
    scopedMachineIds === null
      ? undefined
      : inArray(machines.id, scopedMachineIds);
  const rows = await tx.query.machines.findMany({
    where,
    columns: {
      id: true,
      initials: true,
      name: true,
      ownerId: true,
      invitedOwnerId: true,
      presenceStatus: true,
      createdAt: true,
      modelName: true,
      manufacturer: true,
      year: true,
      pinballmapMachineId: true,
      pinballmapExcluded: true,
    },
    with: {
      owner: { columns: { id: true, name: true } },
      invitedOwner: { columns: { id: true, name: true } },
      pinballmapTitle: {
        columns: { name: true, manufacturer: true, year: true },
      },
    },
  });

  return rows.map((machine) => {
    const manufacturer = getCurrentManufacturer(machine);
    const owner = machine.owner ?? machine.invitedOwner;
    return {
      id: machine.id,
      initials: machine.initials,
      title: machine.name,
      presence: machine.presenceStatus,
      createdAt: machine.createdAt,
      ownerId: owner?.id ?? null,
      ownerName: owner?.name ?? UNASSIGNED_OWNER_NAME,
      manufacturer: manufacturer ?? "Unknown",
      hasManufacturer: manufacturer !== null,
      year: machine.pinballmapTitle?.year ?? machine.year,
      canonicalModelName: machine.pinballmapTitle?.name ?? "",
      legacyModelName: machine.modelName ?? "",
    };
  });
}

const readMachineViewHealth = cache(
  async (
    tx: DbTransaction,
    sortedInitialsKey: string
  ): Promise<Map<string, MachineViewHealth>> =>
    queryMachineViewHealth(tx, sortedInitialsKey.split(","))
);

/**
 * Open-issue health for these machines, one entry per machine with an open
 * issue. Request-deduped: a group page's header and its Machine View ask for
 * the same machines in different orders, so the lookup is keyed on the sorted
 * initials and runs once per request (PP-90to2.5). The result is read-only.
 */
export function getMachineViewHealth(
  tx: DbTransaction,
  machineInitials: readonly string[]
): Promise<Map<string, MachineViewHealth>> {
  if (machineInitials.length === 0)
    return Promise.resolve(new Map<string, MachineViewHealth>());
  // Initials match `^[A-Z0-9]{2,6}$` (the machines table's check constraint),
  // so a comma never appears in one and the key cannot collide.
  return readMachineViewHealth(tx, [...machineInitials].sort().join(","));
}

async function queryMachineViewHealth(
  tx: DbTransaction,
  machineInitials: string[]
): Promise<Map<string, MachineViewHealth>> {
  const rows = await tx
    .select({
      machineInitials: issues.machineInitials,
      cosmetic:
        sql<number>`count(*) filter (where ${issues.severity} = 'cosmetic')`.mapWith(
          Number
        ),
      minor:
        sql<number>`count(*) filter (where ${issues.severity} = 'minor')`.mapWith(
          Number
        ),
      major:
        sql<number>`count(*) filter (where ${issues.severity} = 'major')`.mapWith(
          Number
        ),
      unplayable:
        sql<number>`count(*) filter (where ${issues.severity} = 'unplayable')`.mapWith(
          Number
        ),
      oldestOpenIssueAt: sql<Date | null>`min(${issues.createdAt})`.mapWith(
        issues.createdAt
      ),
    })
    .from(issues)
    .where(
      and(
        inArray(issues.machineInitials, machineInitials),
        notInArray(issues.status, [...CLOSED_STATUSES])
      )
    )
    .groupBy(issues.machineInitials);

  return new Map(
    rows.map((row) => [
      row.machineInitials,
      healthFromSeverityCounts({
        cosmetic: row.cosmetic,
        minor: row.minor,
        major: row.major,
        unplayable: row.unplayable,
        oldestOpenIssueAt: row.oldestOpenIssueAt,
      }),
    ])
  );
}

async function latestTimelineDates(
  tx: DbTransaction,
  machineIds: string[],
  serviceOnly: boolean
): Promise<Map<string, Date>> {
  if (machineIds.length === 0) return new Map();
  const serviceCondition = serviceOnly
    ? inArray(timelineEvents.tag, [...MACHINE_VIEW_SERVICE_TAGS])
    : undefined;
  const rows = await tx
    .selectDistinctOn([timelineEvents.machineId], {
      id: timelineEvents.id,
      machineId: timelineEvents.machineId,
      createdAt: timelineEvents.createdAt,
    })
    .from(timelineEvents)
    .where(
      and(
        inArray(timelineEvents.machineId, machineIds),
        isNull(timelineEvents.deletedAt),
        serviceCondition
      )
    )
    .orderBy(
      timelineEvents.machineId,
      desc(timelineEvents.createdAt),
      desc(timelineEvents.sequence),
      desc(timelineEvents.id)
    );

  return new Map(
    rows.flatMap((row) =>
      row.machineId === null ? [] : [[row.machineId, row.createdAt]]
    )
  );
}

export function getLatestMachineServiceDates(
  tx: DbTransaction,
  machineIds: string[]
): Promise<Map<string, Date>> {
  return latestTimelineDates(tx, machineIds, true);
}

export function getLatestMachineActivityDates(
  tx: DbTransaction,
  machineIds: string[]
): Promise<Map<string, Date>> {
  return latestTimelineDates(tx, machineIds, false);
}

function publicRow(
  candidate: MachineViewCandidate,
  serviceDates: ReadonlyMap<string, Date>
): MachineViewRow {
  const row: MachineViewRow = {
    id: candidate.id,
    initials: candidate.initials,
    title: candidate.title,
    manufacturer: candidate.manufacturer,
    year: candidate.year,
    ownerName: candidate.ownerName,
    hasOwner: candidate.hasOwner,
    presence: candidate.presence,
    createdAt: candidate.createdAt,
    // Every row shows Playability, the open-issue count, and the service age
    // (machine-views §5.3, §5.9).
    health: candidate.health,
    lastServicedAt: serviceDates.get(candidate.id)?.toISOString() ?? null,
  };
  if (candidate.lastActivityAt !== undefined) {
    row.lastActivityAt = candidate.lastActivityAt;
  }
  return row;
}

/**
 * The pipeline the list and its export share: the scope's base rows, the
 * validated View Configuration, and every machine as a candidate carrying
 * only the enrichment the configuration needs.
 */
async function buildMachineViewCandidates(
  tx: DbTransaction,
  { scope, preset, searchParams, viewerId }: LoadMachineViewFromDatabaseArgs,
  {
    allDates = false,
    rowServiceDates = false,
  }: {
    /** Load service and activity dates whatever the sort needs. */
    allDates?: boolean;
    /** The caller shows every row's service date (machine-views §5.9). */
    rowServiceDates?: boolean;
  } = {}
): Promise<{
  baseRows: MachineViewBaseRow[];
  selectedOwners: Map<string, string>;
  groupFilters: MachineGroupFilterResolution;
  validatedState: MachineViewState;
  candidates: MachineViewCandidate[];
  /** The scope's service dates; empty unless the sort or caller needs them. */
  scopeServiceDates: Map<string, Date>;
}> {
  const parsedState = parseMachineViewState(searchParams, preset);
  // The dependency plan reads only the sort, which validation never changes,
  // so it is known before any query returns.
  const dependencyPlan = allDates
    ? { service: true, activity: true }
    : planMachineViewDependencies(parsedState);
  const loadServiceDates = dependencyPlan.service || rowServiceDates;
  const baseRowsPromise = getMachineViewBaseRows(tx, scope);
  // Health and the dates need only the base rows, so they start the moment
  // those land and overlap the owner and tag catalog reads, which are the
  // longer chain (list-views §10.14). Health loads for the whole scope on
  // every request: the Summary Widgets count it across the scope
  // (machine-widgets §2.3) and every row carries it to the browser
  // (machine-views §5.3). When the list shows service dates they load for the
  // whole scope in this wave, so the shown page never waits on a second one
  // after paging (machine-views §5.9); otherwise service and activity dates
  // load only when the sort needs them.
  // Owner values are checked against people who exist, not against the
  // scope's machines: a person who owns nothing here stays selected and
  // matches nothing, since the scope's base rows bound every filter
  // (list-views §10.14, §10.18). `me` survives only for a signed-in viewer
  // (machine-views §4.2).
  // Tag and Collection values are checked against tags that exist and the
  // Collections the viewer can open (collections-and-tags 12.4, 12.5); the
  // machines they match only ever narrow the scope's base rows.
  const [
    baseRows,
    selectedOwners,
    groupFilters,
    health,
    scopeServiceDates,
    activityDates,
  ] = await Promise.all([
    baseRowsPromise,
    getExistingPeople(tx, parsedState.owner, viewerId),
    resolveMachineGroupFilters(tx, parsedState, viewerId),
    baseRowsPromise.then((rows) =>
      getMachineViewHealth(
        tx,
        rows.map((row) => row.initials)
      )
    ),
    baseRowsPromise.then((rows) =>
      loadServiceDates
        ? getLatestMachineServiceDates(
            tx,
            rows.map((row) => row.id)
          )
        : new Map<string, Date>()
    ),
    baseRowsPromise.then((rows) =>
      dependencyPlan.activity
        ? getLatestMachineActivityDates(
            tx,
            rows.map((row) => row.id)
          )
        : new Map<string, Date>()
    ),
  ]);
  const validatedState = {
    ...parsedState,
    owner: parsedState.owner.filter((ownerId) => selectedOwners.has(ownerId)),
    tag: groupFilters.tag.values,
    collection: groupFilters.collection.values,
  };
  const candidates: MachineViewCandidate[] = baseRows.map((machine) => {
    const row: MachineViewCandidate = {
      id: machine.id,
      initials: machine.initials,
      title: machine.title,
      manufacturer: machine.manufacturer,
      year: machine.year,
      ownerId: machine.ownerId,
      ownerName: machine.ownerName,
      hasOwner: machine.ownerId !== null,
      presence: machine.presence,
      createdAt: machine.createdAt.toISOString(),
      canonicalModelName: machine.canonicalModelName,
      legacyModelName: machine.legacyModelName,
      health:
        health.get(machine.initials) ??
        healthFromSeverityCounts({
          cosmetic: 0,
          minor: 0,
          major: 0,
          unplayable: 0,
          oldestOpenIssueAt: null,
        }),
    };
    if (dependencyPlan.service) {
      row.lastServicedAt =
        scopeServiceDates.get(machine.id)?.toISOString() ?? null;
    }
    if (dependencyPlan.activity) {
      row.lastActivityAt = activityDates.get(machine.id)?.toISOString() ?? null;
    }
    return row;
  });
  return {
    baseRows,
    selectedOwners,
    groupFilters,
    validatedState,
    candidates,
    scopeServiceDates,
  };
}

/**
 * The ids of the machines the Tag and Collection filters match
 * (collections-and-tags §12), or null when neither is set. The Summary
 * Widgets still count every candidate in the scope (machine-widgets §2.3);
 * only the list narrows.
 */
function machineGroupIds(
  groupFilters: MachineGroupFilterResolution
): Set<string> | null {
  return groupFilters.machines === null
    ? null
    : new Set(groupFilters.machines.map((machine) => machine.id));
}

/** The state the filter reads: the URL's `me` becomes the viewer's own id. */
function withMeResolved(
  state: MachineViewState,
  viewerId: string | null
): MachineViewState {
  return {
    ...state,
    owner: state.owner.map((ownerId) =>
      ownerId === ME_OWNER_ID && viewerId !== null ? viewerId : ownerId
    ),
  };
}

/**
 * The Owner filter's people: the scope's owners, plus any selected owner with
 * nothing here, so the filter control can still show the selection. Me is a
 * shortcut the control offers on its own (machine-views §3.13), never a
 * person.
 */
function ownerOptionsFor(
  selectedOwners: ReadonlyMap<string, string>,
  baseRows: readonly MachineViewBaseRow[]
): MachineViewResult["ownerOptions"] {
  const ownerOptionsById = new Map<string, string>(
    [...selectedOwners].filter(([id]) => id !== ME_OWNER_ID)
  );
  for (const row of baseRows) {
    ownerOptionsById.set(row.ownerId ?? UNASSIGNED_OWNER_ID, row.ownerName);
  }
  return [...ownerOptionsById]
    .map(([id, name]) => ({ id, name }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

export async function loadMachineViewFromDatabase(
  tx: DbTransaction,
  args: LoadMachineViewFromDatabaseArgs
): Promise<MachineViewResult> {
  const { preset, viewerId } = args;
  const {
    baseRows,
    selectedOwners,
    groupFilters,
    validatedState,
    candidates,
    scopeServiceDates,
  } = await buildMachineViewCandidates(tx, args, { rowServiceDates: true });
  // The URL and the returned state keep `me`; only the filter resolves it.
  const applied = applyMachineViewState(
    candidates,
    withMeResolved(validatedState, viewerId),
    machineGroupIds(groupFilters)
  );
  const state = { ...validatedState, page: applied.page };
  return {
    rows: applied.rows.map((row) => publicRow(row, scopeServiceDates)),
    scopeCount: baseRows.length,
    totalCount: applied.totalCount,
    summary: summarizeMachineView(candidates),
    state,
    ownerOptions: ownerOptionsFor(selectedOwners, baseRows),
    tagOptions: groupFilters.tag.options,
    collectionOptions: groupFilters.collection.options,
    permittedFields: [...getMachineViewPreset(preset).permittedFields],
    offersMe: viewerId !== null,
    signedIn: viewerId !== null,
    matchingIds: applied.matchingIds,
  };
}

/**
 * Every machine matching the View Configuration across all pages, in the
 * list's sort order (machine-views §3.15). The list's own pipeline picks and
 * orders them, so the export is the list without paging.
 */
export async function loadMachineExportRows(
  tx: DbTransaction,
  args: LoadMachineViewFromDatabaseArgs
): Promise<MachineExportRow[]> {
  // The export always carries Last Serviced and Last Activity, so it loads
  // both dates whatever the configuration needs; filters and sort are the
  // list's own.
  const { baseRows, groupFilters, validatedState, candidates } =
    await buildMachineViewCandidates(tx, args, { allDates: true });
  const { matchingIds } = applyMachineViewState(
    candidates,
    withMeResolved(validatedState, args.viewerId),
    machineGroupIds(groupFilters)
  );
  const baseRowsById = new Map(baseRows.map((row) => [row.id, row]));
  const candidatesById = new Map(candidates.map((row) => [row.id, row]));
  return matchingIds.flatMap((id) => {
    const base = baseRowsById.get(id);
    const candidate = candidatesById.get(id);
    if (base === undefined || candidate === undefined) return [];
    return [
      {
        id: base.initials,
        name: base.title,
        // The catalog title carries the edition, such as "Godzilla (Premium)".
        model: base.canonicalModelName,
        manufacturer: base.hasManufacturer ? base.manufacturer : null,
        year: base.year,
        ownerName: base.ownerId === null ? null : base.ownerName,
        createdAt: candidate.createdAt,
        presence: candidate.presence,
        playability: candidate.health.playability,
        openIssues: candidate.health.openIssues,
        lastServicedAt: candidate.lastServicedAt ?? null,
        lastActivityAt: candidate.lastActivityAt ?? null,
      },
    ];
  });
}

/** A machine as a printed label names it: its identity and owner. */
export interface MachineViewIdentity {
  id: string;
  initials: string;
  name: string;
  /** The owner's id (an Active or Invited account), or null for none. */
  ownerId: string | null;
  /** The owner's display name, or null when the machine has none. */
  ownerName: string | null;
}

/** What a print page that picks machines by the list's filters needs. */
export interface MachineViewMatches {
  /** The validated View Configuration, as the list itself would run it. */
  state: MachineViewState;
  ownerOptions: MachineViewResult["ownerOptions"];
  tagOptions: MachineViewResult["tagOptions"];
  collectionOptions: MachineViewResult["collectionOptions"];
  signedIn: boolean;
  /** Every machine in the scope, in machine-title order. */
  scope: MachineViewIdentity[];
  /** Every matching machine's id across all pages, in the list's sort order. */
  matchingIds: string[];
}

/**
 * Every machine matching the View Configuration across all pages, with every
 * machine in the scope, for a page that prints machines picked by the list's
 * own filters (coin-door-stickers §4.4–§4.9). The list's pipeline picks and
 * orders them, as for Export (machine-views §2.1).
 */
export async function loadMachineViewMatchesFromDatabase(
  tx: DbTransaction,
  args: LoadMachineViewFromDatabaseArgs
): Promise<MachineViewMatches> {
  const { baseRows, selectedOwners, groupFilters, validatedState, candidates } =
    await buildMachineViewCandidates(tx, args);
  const { matchingIds } = applyMachineViewState(
    candidates,
    withMeResolved(validatedState, args.viewerId),
    machineGroupIds(groupFilters)
  );
  // The scope in title order: the list's own sort by machine, unfiltered.
  const { matchingIds: scopeOrder } = applyMachineViewState(
    candidates,
    {
      ...validatedState,
      q: "",
      presence: "all",
      status: [],
      severity: [],
      owner: [],
      tag: [],
      collection: [],
      sort: "machine",
      dir: "asc",
    },
    null
  );
  const baseRowsById = new Map(baseRows.map((row) => [row.id, row]));
  return {
    state: validatedState,
    ownerOptions: ownerOptionsFor(selectedOwners, baseRows),
    tagOptions: groupFilters.tag.options,
    collectionOptions: groupFilters.collection.options,
    signedIn: args.viewerId !== null,
    scope: scopeOrder.flatMap((id) => {
      const row = baseRowsById.get(id);
      if (row === undefined) return [];
      return [
        {
          id: row.id,
          initials: row.initials,
          name: row.title,
          ownerId: row.ownerId,
          ownerName: row.ownerId === null ? null : row.ownerName,
        },
      ];
    }),
    matchingIds,
  };
}

/** {@link loadMachineViewMatchesFromDatabase} for the current viewer. */
export async function loadMachineViewMatches({
  scope,
  preset,
  searchParams,
}: LoadMachineViewArgs): Promise<MachineViewMatches> {
  const viewer = await getViewer();
  return loadMachineViewMatchesFromDatabase(db, {
    scope,
    preset,
    searchParams,
    viewerId: viewer.userId ?? null,
  });
}

/**
 * `cache()` keys on argument identity, so a scope crosses it as a kind plus
 * one id string. These two functions are the only place that pairing lives.
 */
function scopeId(scope: MachineViewScope): string {
  switch (scope.kind) {
    case "all":
      return "";
    case "collection":
      return scope.collectionId;
    case "tag":
      return `${scope.tagType}/${scope.slug}`;
    case "handTag":
      return scope.tagId;
  }
}

/**
 * A collection scope's pre-read member ids as one string, or null when the
 * scope reads them itself. The ids are uuids, so a comma never appears in one.
 */
function scopeMachineIdsKey(scope: MachineViewScope): string | null {
  return scope.kind === "collection" && scope.machineIds !== undefined
    ? scope.machineIds.join(",")
    : null;
}

function scopeFromId(
  kind: MachineViewScope["kind"],
  id: string,
  machineIdsKey: string | null
): MachineViewScope {
  switch (kind) {
    case "all":
      return { kind: "all" };
    case "collection":
      return machineIdsKey === null
        ? { kind: "collection", collectionId: id }
        : {
            kind: "collection",
            collectionId: id,
            machineIds: machineIdsKey === "" ? [] : machineIdsKey.split(","),
          };
    case "tag": {
      // The tag type never contains "/"; the slug may, once decoded.
      const split = id.indexOf("/");
      const tagType = id.slice(0, split);
      return isTagTypeId(tagType)
        ? { kind: "tag", tagType, slug: id.slice(split + 1) }
        : { kind: "tag", tagType: "manufacturer", slug: "" };
    }
    case "handTag":
      return { kind: "handTag", tagId: id };
  }
}

const loadMachineViewCached = cache(
  async (
    scopeKind: MachineViewScope["kind"],
    id: string,
    machineIdsKey: string | null,
    preset: MachineViewPresetId,
    serializedSearchParams: string,
    viewerId: string | null
  ): Promise<MachineViewResult> =>
    loadMachineViewFromDatabase(db, {
      scope: scopeFromId(scopeKind, id, machineIdsKey),
      preset,
      searchParams: new URLSearchParams(serializedSearchParams),
      viewerId,
    })
);

/** Loads one Surface's Machine View for the current viewer. */
export async function loadMachineView({
  scope,
  preset,
  searchParams,
  withMatchingIds = false,
}: LoadMachineViewArgs): Promise<MachineViewResult> {
  const viewer = await getViewer();
  const { matchingIds, ...result } = await loadMachineViewCached(
    scope.kind,
    scopeId(scope),
    scopeMachineIdsKey(scope),
    preset,
    searchParams.toString(),
    viewer.userId ?? null
  );
  // Most Surfaces never need every id, so they stay off the page payload.
  return withMatchingIds && matchingIds !== undefined
    ? { ...result, matchingIds }
    : result;
}
