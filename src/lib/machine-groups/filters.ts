import "server-only";

import { eq, inArray } from "drizzle-orm";
import type { DbTransaction } from "~/server/db";
import { collectionMachines, machines } from "~/server/db/schema";
import { getMyCollectionOptions } from "~/lib/collections/list";
import type { CollectionMachine } from "~/lib/collections/types";
import { tagGroupKey, tagGroupLabel } from "~/lib/tags/groups";
import { listTags, resolveTagSlugAliases } from "~/lib/tags/tags";
import {
  automaticTagFilterValue,
  canonicalCollectionFilterValues,
  canonicalTagFilterValues,
  parseTagFilterValue,
  type CollectionFilterOption,
  type TagFilterOption,
} from "./filter-values";

/** A machine a Tag or Collection filter matches, by both its handles. */
export type MatchedMachine = Pick<CollectionMachine, "id" | "initials">;

interface OfferedTag {
  option: TagFilterOption;
  machines: readonly MatchedMachine[];
}

/** What a viewer's Tag and Collection filters can select. */
interface MachineGroupCatalog {
  /** Every tag the Tag filter offers, by filter value, in browse order. */
  tags: Map<string, OfferedTag>;
  /** A hand-applied tag's slug by its id, to follow a merge (11.19). */
  handSlugsById: Map<string, string>;
  /** The Collections the Collection filter offers: My Collections (12.4). */
  collections: CollectionFilterOption[];
}

/**
 * Every tag the Tag filter offers, in the tag browse's order (12.2, 7.3,
 * 11.14), each with its machines in every presence state, hand-applied tags
 * with no machines too; and the viewer's My Collections (5.1, 5.5).
 */
async function loadCatalog(
  tx: DbTransaction,
  viewerId: string | null
): Promise<MachineGroupCatalog> {
  const [groups, collections] = await Promise.all([
    listTags(tx),
    getMyCollectionOptions(tx, viewerId),
  ]);
  const tags = new Map<string, OfferedTag>();
  const handSlugsById = new Map<string, string>();
  for (const group of groups) {
    const groupOption = {
      group: tagGroupKey(group),
      groupLabel: tagGroupLabel(group),
    };
    for (const tag of group.tags) {
      const value =
        tag.kind === "automatic"
          ? automaticTagFilterValue(tag.type, tag.slug)
          : tag.slug;
      if (tag.kind === "hand") handSlugsById.set(tag.id, tag.slug);
      tags.set(value, {
        option: { value, label: tag.name, ...groupOption },
        machines: tag.machines,
      });
    }
  }
  return { tags, handSlugsById, collections };
}

/** The Tag and Collection selections a View Configuration holds. */
export interface MachineGroupSelection {
  tag: readonly string[];
  collection: readonly string[];
}

type SelectionKeeper = (selection: MachineGroupSelection) => {
  tag: string[];
  collection: string[];
};

/**
 * Validates selections against the catalog (12.5; list-views §9.3, §10.14),
 * the same way for a URL and a Saved View: a renamed or moved tag keeps its
 * slug; a merged tag's slug leads to the tag it was merged into; a deleted
 * tag, an automatic tag no machine carries any more, and a Collection the
 * viewer cannot open drop out. Every merge among `selections` is read at once.
 */
async function selectionKeeper(
  tx: DbTransaction,
  catalog: MachineGroupCatalog,
  selections: readonly MachineGroupSelection[]
): Promise<SelectionKeeper> {
  const missing = new Set(
    selections.flatMap(({ tag }) =>
      tag.filter(
        (value) =>
          !catalog.tags.has(value) &&
          parseTagFilterValue(value)?.kind === "hand"
      )
    )
  );
  const aliases = await resolveTagSlugAliases(tx, [...missing]);
  const permitted = new Set(catalog.collections.map(({ id }) => id));
  const currentTag = (value: string): string[] => {
    if (catalog.tags.has(value)) return [value];
    const targetId = aliases.get(value);
    const target =
      targetId === undefined ? undefined : catalog.handSlugsById.get(targetId);
    return target === undefined ? [] : [target];
  };
  return (selection) => ({
    tag: canonicalTagFilterValues(selection.tag.flatMap(currentTag)),
    collection: canonicalCollectionFilterValues(selection.collection).filter(
      (id) => permitted.has(id)
    ),
  });
}

/** The machines both lists hold; a null list places no bound. */
function intersectMachines(
  left: MatchedMachine[] | null,
  right: MatchedMachine[] | null
): MatchedMachine[] | null {
  if (left === null) return right;
  if (right === null) return left;
  const ids = new Set(right.map(({ id }) => id));
  return left.filter(({ id }) => ids.has(id));
}

/**
 * The machines a Tag filter selection matches (12.3): for every tag type with
 * a selected tag, a machine holds at least one of that type's selected tags.
 * Tags with no tag type count as one group.
 */
function machinesMatchingTags(
  selected: readonly string[],
  tags: ReadonlyMap<string, OfferedTag>
): MatchedMachine[] {
  const byGroup = new Map<string, Map<string, MatchedMachine>>();
  for (const value of selected) {
    const tag = tags.get(value);
    if (tag === undefined) continue;
    const union =
      byGroup.get(tag.option.group) ?? new Map<string, MatchedMachine>();
    for (const machine of tag.machines) union.set(machine.id, machine);
    byGroup.set(tag.option.group, union);
  }
  return (
    [...byGroup.values()]
      .map((union) => [...union.values()])
      .reduce<MatchedMachine[] | null>(intersectMachines, null) ?? []
  );
}

/** The machines in any of `collectionIds` (12.4), in every presence state. */
function machinesInCollections(
  tx: DbTransaction,
  collectionIds: string[]
): Promise<MatchedMachine[]> {
  return tx
    .selectDistinct({ id: machines.id, initials: machines.initials })
    .from(collectionMachines)
    .innerJoin(machines, eq(machines.id, collectionMachines.machineId))
    .where(inArray(collectionMachines.collectionId, collectionIds));
}

export interface MachineGroupFilterResolution {
  /** The Tag selection, each value naming a tag that exists, canonical. */
  tag: { values: string[]; options: TagFilterOption[] };
  /**
   * The Collection selection, each value a Collection the viewer can open,
   * canonical. A URL naming any other Collection, including one the viewer
   * has lost access to, reveals nothing of it: the value is dropped before
   * any membership is read.
   */
  collection: { values: string[]; options: CollectionFilterOption[] };
  /**
   * The machines both filters match, or null when neither has a selection.
   * A list's scope still bounds them: on a Collection or Tag tab these
   * filters only narrow (collections-and-tags 4.4).
   */
  machines: MatchedMachine[] | null;
}

/**
 * Resolves a list's Tag and Collection filters together (12.1–12.5). Tags
 * are public (7.1); Collections are the viewer's own My Collections.
 */
export async function resolveMachineGroupFilters(
  tx: DbTransaction,
  selection: MachineGroupSelection,
  viewerId: string | null
): Promise<MachineGroupFilterResolution> {
  const catalog = await loadCatalog(tx, viewerId);
  const keep = await selectionKeeper(tx, catalog, [selection]);
  const { tag, collection } = keep(selection);
  const collectionMachinesMatched =
    collection.length === 0
      ? null
      : await machinesInCollections(tx, collection);
  return {
    tag: {
      values: tag,
      options: [...catalog.tags.values()].map(({ option }) => option),
    },
    collection: { values: collection, options: catalog.collections },
    machines: intersectMachines(
      tag.length === 0 ? null : machinesMatchingTags(tag, catalog.tags),
      collectionMachinesMatched
    ),
  };
}

/**
 * A validator for the Tag and Collection selections of several stored
 * configurations (list-views §10.14), checked exactly as URL values are, with
 * one read of tags, Collections and merges for all of them. `viewerId` is the
 * account that owns them.
 */
export async function machineGroupSelectionKeeper(
  tx: DbTransaction,
  selections: readonly MachineGroupSelection[],
  viewerId: string
): Promise<SelectionKeeper> {
  // Nothing to check when no configuration holds a Tag or Collection value.
  if (
    selections.every(
      ({ tag, collection }) => tag.length === 0 && collection.length === 0
    )
  ) {
    return () => ({ tag: [], collection: [] });
  }
  return selectionKeeper(tx, await loadCatalog(tx, viewerId), selections);
}
