import "server-only";

import { and, asc, eq, inArray, or } from "drizzle-orm";
import type { DbTransaction } from "~/server/db";
import {
  collectionCollaborators,
  collectionMachines,
  collections,
  machines,
} from "~/server/db/schema";
import type { CollectionMachine } from "~/lib/collections/types";
import { listTags, resolveTagSlugAlias } from "~/lib/tags/tags";
import type { TagGroup } from "~/lib/tags/types";
import {
  automaticTagFilterValue,
  canonicalCollectionFilterValues,
  canonicalTagFilterValues,
  parseTagFilterValue,
  type CollectionFilterOption,
  type TagFilterOption,
} from "./filter-values";

/** The group key and heading of the tags with no tag type (12.3, 7.3). */
const UNTYPED_GROUP_KEY = "untyped";
const UNTYPED_GROUP_LABEL = "Other tags";

/** A machine a Tag or Collection filter matches, by both its handles. */
export type MatchedMachine = Pick<CollectionMachine, "id" | "initials">;

interface OfferedTag {
  option: TagFilterOption;
  machines: readonly MatchedMachine[];
}

interface TagCatalog {
  /** Every tag the filter offers, by filter value, in browse order. */
  offered: Map<string, OfferedTag>;
  /** A hand-applied tag's slug by its id, to follow a merge (11.19). */
  handSlugsById: Map<string, string>;
}

function groupKeyAndLabel(group: TagGroup): { key: string; label: string } {
  switch (group.kind) {
    case "automatic":
      return { key: group.type.id, label: group.type.label };
    case "hand":
      return { key: group.type.id, label: group.type.name };
    case "untyped":
      return { key: UNTYPED_GROUP_KEY, label: UNTYPED_GROUP_LABEL };
  }
}

/**
 * Every tag the Tag filter offers, in the tag browse's order (12.2, 7.3,
 * 11.14), each with its machines in every presence state. Hand-applied tags
 * with no machines are offered too.
 */
function tagCatalog(groups: readonly TagGroup[]): TagCatalog {
  const offered = new Map<string, OfferedTag>();
  const handSlugsById = new Map<string, string>();
  for (const group of groups) {
    const { key, label } = groupKeyAndLabel(group);
    for (const tag of group.tags) {
      const value =
        tag.kind === "automatic"
          ? automaticTagFilterValue(tag.type, tag.slug)
          : tag.slug;
      if (tag.kind === "hand") handSlugsById.set(tag.id, tag.slug);
      offered.set(value, {
        option: { value, label: tag.name, groupKey: key, groupLabel: label },
        machines: tag.machines,
      });
    }
  }
  return { offered, handSlugsById };
}

/**
 * The machines a Tag filter selection matches (12.3): for every tag type with
 * a selected tag, a machine holds at least one of that type's selected tags.
 * Tags with no tag type count as one group.
 */
function machinesMatchingTags(
  selected: readonly string[],
  offered: ReadonlyMap<string, OfferedTag>
): MatchedMachine[] {
  const byGroup = new Map<string, Map<string, MatchedMachine>>();
  for (const value of selected) {
    const tag = offered.get(value);
    if (tag === undefined) continue;
    const union =
      byGroup.get(tag.option.groupKey) ?? new Map<string, MatchedMachine>();
    for (const machine of tag.machines) union.set(machine.id, machine);
    byGroup.set(tag.option.groupKey, union);
  }
  const [first, ...rest] = [...byGroup.values()];
  if (first === undefined) return [];
  return [...first.values()].filter((machine) =>
    rest.every((group) => group.has(machine.id))
  );
}

/**
 * Each value resolved to a tag that exists now (12.5), or null: a renamed or
 * moved tag keeps its slug; a merged tag's slug leads to the tag it was
 * merged into; a deleted tag, or an automatic tag no machine carries any
 * more, drops out (list-views §9.3, §10.14).
 */
async function resolveTagValues(
  tx: DbTransaction,
  values: readonly string[],
  catalog: TagCatalog
): Promise<Map<string, string | null>> {
  const unique = [...new Set(values)];
  const resolved = await Promise.all(
    unique.map(async (value): Promise<string | null> => {
      if (catalog.offered.has(value)) return value;
      const parsed = parseTagFilterValue(value);
      if (parsed?.kind !== "hand") return null;
      const targetId = await resolveTagSlugAlias(tx, parsed.slug);
      return targetId === null
        ? null
        : (catalog.handSlugsById.get(targetId) ?? null);
    })
  );
  return new Map(
    unique.map((value, index) => [value, resolved[index] ?? null])
  );
}

/** `values` with every value replaced by the tag it resolves to, canonical. */
function keepResolvedTags(
  values: readonly string[],
  resolved: ReadonlyMap<string, string | null>
): string[] {
  return canonicalTagFilterValues(
    values.flatMap((value) => {
      const tag = resolved.get(value);
      return tag === null || tag === undefined ? [] : [tag];
    })
  );
}

export interface TagFilterResolution {
  /** The selection, each value naming a tag that exists, canonical. */
  values: string[];
  /** Every tag the filter offers, in browse order. */
  options: TagFilterOption[];
  /** The machines the selection matches, or null when nothing is selected. */
  machines: MatchedMachine[] | null;
}

/**
 * Validates a Tag filter selection and finds the machines it matches. Tags
 * are public (7.1), so every viewer gets the same answer.
 */
export async function resolveTagFilter(
  tx: DbTransaction,
  values: readonly string[]
): Promise<TagFilterResolution> {
  const catalog = tagCatalog(await listTags(tx));
  const requested = canonicalTagFilterValues(values);
  const selected = keepResolvedTags(
    requested,
    await resolveTagValues(tx, requested, catalog)
  );
  return {
    values: selected,
    options: [...catalog.offered.values()].map(({ option }) => option),
    machines:
      selected.length === 0
        ? null
        : machinesMatchingTags(selected, catalog.offered),
  };
}

/**
 * The Collections the Collection filter offers (12.4): the ones the viewer's
 * My Collections lists, which they own or are an Editor of (§5.1), by name.
 * Nothing for an anonymous visitor, who has no My Collections (5.5).
 */
export async function getFilterableCollections(
  tx: DbTransaction,
  viewerId: string | null
): Promise<CollectionFilterOption[]> {
  if (viewerId === null) return [];
  return tx
    .select({ id: collections.id, name: collections.name })
    .from(collections)
    .where(
      or(
        eq(collections.ownerId, viewerId),
        inArray(
          collections.id,
          tx
            .select({ id: collectionCollaborators.collectionId })
            .from(collectionCollaborators)
            .where(
              and(
                eq(collectionCollaborators.userId, viewerId),
                eq(collectionCollaborators.role, "editor")
              )
            )
        )
      )
    )
    .orderBy(asc(collections.name), asc(collections.id));
}

/** The machines in any of `collectionIds` (12.4), in every presence state. */
async function machinesInCollections(
  tx: DbTransaction,
  collectionIds: readonly string[]
): Promise<MatchedMachine[]> {
  const rows = await tx
    .selectDistinct({ id: machines.id, initials: machines.initials })
    .from(collectionMachines)
    .innerJoin(machines, eq(machines.id, collectionMachines.machineId))
    .where(inArray(collectionMachines.collectionId, [...collectionIds]));
  return rows;
}

export interface CollectionFilterResolution {
  /** The selection, each value a Collection the viewer can open, canonical. */
  values: string[];
  options: CollectionFilterOption[];
  /** The machines the selection matches, or null when nothing is selected. */
  machines: MatchedMachine[] | null;
}

/**
 * Validates a Collection filter selection for one viewer and finds the
 * machines it matches. Only the Collections the viewer's My Collections
 * lists can be selected, so a URL naming any other Collection, including one
 * the viewer has lost access to, reveals nothing of it: the value is dropped
 * (12.5) before any membership is read.
 */
export async function resolveCollectionFilter(
  tx: DbTransaction,
  values: readonly string[],
  viewerId: string | null
): Promise<CollectionFilterResolution> {
  const options = await getFilterableCollections(tx, viewerId);
  const permitted = new Set(options.map((option) => option.id));
  const selected = canonicalCollectionFilterValues(values).filter((id) =>
    permitted.has(id)
  );
  return {
    values: selected,
    options,
    machines:
      selected.length === 0 ? null : await machinesInCollections(tx, selected),
  };
}

export interface MachineGroupFilterResolution {
  tag: TagFilterResolution;
  collection: CollectionFilterResolution;
  /**
   * The machines both filters match, or null when neither has a selection.
   * A list's scope still bounds them: on a Collection or Tag tab these
   * filters only narrow (collections-and-tags 4.4).
   */
  machines: MatchedMachine[] | null;
}

/** Resolves a list's Tag and Collection filters together (12.1). */
export async function resolveMachineGroupFilters(
  tx: DbTransaction,
  selection: { tag: readonly string[]; collection: readonly string[] },
  viewerId: string | null
): Promise<MachineGroupFilterResolution> {
  const [tag, collection] = await Promise.all([
    resolveTagFilter(tx, selection.tag),
    resolveCollectionFilter(tx, selection.collection, viewerId),
  ]);
  let matched: MatchedMachine[] | null = null;
  for (const machinesOfFilter of [tag.machines, collection.machines]) {
    if (machinesOfFilter === null) continue;
    if (matched === null) {
      matched = machinesOfFilter;
      continue;
    }
    const ids = new Set(machinesOfFilter.map((machine) => machine.id));
    matched = matched.filter((machine) => ids.has(machine.id));
  }
  return { tag, collection, machines: matched };
}

/** The Tag and Collection selections a stored configuration holds. */
export interface MachineGroupSelection {
  tag: string[];
  collection: string[];
}

/**
 * Re-validates the Tag and Collection selections of several stored
 * configurations at once (list-views §10.14, collections-and-tags 12.5), with
 * one tag read for all of them. `viewerId` is the account that owns them.
 */
export async function keepExistingMachineGroupSelections<
  State extends MachineGroupSelection,
>(
  tx: DbTransaction,
  states: readonly State[],
  viewerId: string
): Promise<State[]> {
  const [catalog, collectionOptions] = await Promise.all([
    listTags(tx).then(tagCatalog),
    getFilterableCollections(tx, viewerId),
  ]);
  const resolvedTags = await resolveTagValues(
    tx,
    states.flatMap((state) => canonicalTagFilterValues(state.tag)),
    catalog
  );
  const permitted = new Set(collectionOptions.map((option) => option.id));
  return states.map((state) => ({
    ...state,
    tag: keepResolvedTags(state.tag, resolvedTags),
    collection: canonicalCollectionFilterValues(state.collection).filter((id) =>
      permitted.has(id)
    ),
  }));
}
