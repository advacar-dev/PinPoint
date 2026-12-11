import "server-only";

import { cache } from "react";
import { and, asc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, type DbTransaction } from "~/server/db";
import {
  machines,
  machineTags,
  opdbMachines,
  pinballmapCatalog,
  tags,
  tagSlugAliases,
  tagTypes,
} from "~/server/db/schema";
import type { CollectionMachine } from "~/lib/collections/types";
import type { PickerMachine } from "~/lib/collections/user";
import { isRemoved } from "~/lib/machines/presence";
import { machineNotRemoved } from "~/lib/machines/queries";
import {
  getCurrentManufacturer,
  groupManufacturerTags,
} from "~/lib/machines/manufacturer";
import { getOpdbRecords } from "~/lib/opdb/records";
import type { OpdbMachine } from "~/lib/opdb/types";
import { buildTagGroups, compareTagNames } from "./groups";
import { displayTag, playersTag, typeTag, type TagLabel } from "./opdb";
import {
  handTagHref,
  handTagTypeHref,
  isTagTypeId,
  tagHref,
  type AutomaticTag,
  type HandTag,
  type HandTagGroup,
  type HandTagType,
  type MachineTag,
  type TagGroup,
  type TagTypeId,
} from "./types";

type AutomaticTagsByType = Record<TagTypeId, AutomaticTag[]>;

/** Members other than Removed ones: the count a tag shows (spec 7.9). */
function countNotRemoved(tagged: readonly CollectionMachine[]): number {
  return tagged.filter((machine) => !isRemoved(machine.presenceStatus)).length;
}

/**
 * The model facts the Type, Display and Player Count tags read. A catalog-linked
 * machine gets them from its title's OPDB record; an uncataloged one from its
 * own hand-entered columns (spec 9.1). Null when the machine has neither.
 */
type ModelFacts = Pick<OpdbMachine, "type" | "display" | "playerCount">;

interface Member {
  machine: CollectionMachine;
  manufacturer: string | null;
  model: ModelFacts | null;
}

/** Group members under the label each maps to, ordered by the label's rank. */
function groupByLabel(
  type: TagTypeId,
  members: readonly Member[],
  labelOf: (model: ModelFacts) => TagLabel | null
): AutomaticTag[] {
  const groups = new Map<
    string,
    { label: TagLabel; machines: CollectionMachine[] }
  >();
  for (const member of members) {
    const label = member.model === null ? null : labelOf(member.model);
    if (label === null) continue;
    const group = groups.get(label.slug);
    if (group) group.machines.push(member.machine);
    else groups.set(label.slug, { label, machines: [member.machine] });
  }
  return [...groups.values()]
    .sort((left, right) => left.label.rank - right.label.rank)
    .map(({ label, machines: tagged }): AutomaticTag => ({
      kind: "automatic",
      type,
      slug: label.slug,
      name: label.name,
      href: tagHref(type, label.slug),
      machines: tagged,
      machineCount: countNotRemoved(tagged),
    }));
}

/**
 * Every tag with at least one machine, by tag type, covering machines in any
 * presence state. Membership is derived from stored machine, catalog and OPDB
 * rows, so reading a tag never calls an external service (spec
 * collections-and-tags 7.6). Type, Display and Player Count tags come from the
 * OPDB record of a machine's catalog title, or from the hand-entered model of
 * an uncataloged machine (spec 9.1–9.2).
 */
async function loadAutomaticTags(
  tx: DbTransaction
): Promise<AutomaticTagsByType> {
  // One query: each machine with its catalog title and that title's OPDB
  // record. The record is the title's own row when the copy holds it, else the
  // machine-level row an alias belongs to, so the tags need no second read.
  // The SQL below restates `machineLevelOpdbId` (src/lib/opdb/parse.ts) and the
  // own-record-first fallback of `getOpdbRecords` (src/lib/opdb/records.ts).
  // Change them together; the "tag catalog OPDB lookup" integration test runs
  // this path and `getOpdbRecords` over the same ids and fails when they differ.
  const ownRecord = alias(opdbMachines, "own_opdb_record");
  const levelRecord = alias(opdbMachines, "level_opdb_record");
  const titleOpdbId = pinballmapCatalog.opdbId;
  const aliasAt = sql`position('-A' in ${titleOpdbId})`;
  const machineLevelId = sql<
    string | null
  >`case when ${aliasAt} > 0 then left(${titleOpdbId}, ${aliasAt} - 1) else ${titleOpdbId} end`;
  const rows = await tx
    .select({
      id: machines.id,
      initials: machines.initials,
      name: machines.name,
      presenceStatus: machines.presenceStatus,
      manufacturer: machines.manufacturer,
      pinballmapMachineId: machines.pinballmapMachineId,
      pinballmapExcluded: machines.pinballmapExcluded,
      type: machines.type,
      display: machines.display,
      playerCount: machines.playerCount,
      titleId: pinballmapCatalog.pinballmapMachineId,
      titleManufacturer: pinballmapCatalog.manufacturer,
      ownId: ownRecord.opdbId,
      ownType: ownRecord.type,
      ownDisplay: ownRecord.display,
      ownPlayerCount: ownRecord.playerCount,
      levelId: levelRecord.opdbId,
      levelType: levelRecord.type,
      levelDisplay: levelRecord.display,
      levelPlayerCount: levelRecord.playerCount,
    })
    .from(machines)
    .leftJoin(
      pinballmapCatalog,
      eq(pinballmapCatalog.pinballmapMachineId, machines.pinballmapMachineId)
    )
    .leftJoin(ownRecord, eq(ownRecord.opdbId, titleOpdbId))
    .leftJoin(levelRecord, eq(levelRecord.opdbId, machineLevelId))
    .orderBy(asc(machines.name));

  /** The OPDB record's model facts, or null when the copy holds neither row. */
  const opdbModelOf = (row: (typeof rows)[number]): ModelFacts | null => {
    if (row.ownId !== null) {
      return {
        type: row.ownType,
        display: row.ownDisplay,
        playerCount: row.ownPlayerCount,
      };
    }
    if (row.levelId !== null) {
      return {
        type: row.levelType,
        display: row.levelDisplay,
        playerCount: row.levelPlayerCount,
      };
    }
    return null;
  };

  const members: Member[] = rows.map((row) => ({
    machine: {
      id: row.id,
      initials: row.initials,
      name: row.name,
      presenceStatus: row.presenceStatus,
    },
    manufacturer: getCurrentManufacturer({
      pinballmapMachineId: row.pinballmapMachineId,
      pinballmapExcluded: row.pinballmapExcluded,
      manufacturer: row.manufacturer,
      pinballmapTitle:
        row.titleId === null ? null : { manufacturer: row.titleManufacturer },
    }),
    // The CHECK `machines_manual_model_requires_excluded` keeps the
    // hand-entered columns null on any other machine, so the two sources
    // never both apply.
    model: row.pinballmapExcluded
      ? {
          type: row.type,
          display: row.display,
          playerCount: row.playerCount,
        }
      : opdbModelOf(row),
  }));

  return {
    manufacturer: groupManufacturerTags(members).map((group): AutomaticTag => {
      const tagged = group.machines.map((member) => member.machine);
      return {
        kind: "automatic",
        type: "manufacturer",
        slug: group.slug,
        name: group.name,
        href: tagHref("manufacturer", group.slug),
        machines: tagged,
        machineCount: countNotRemoved(tagged),
      };
    }),
    type: groupByLabel("type", members, (model) => typeTag(model.type)),
    display: groupByLabel("display", members, (model) =>
      displayTag(model.display)
    ),
    "player-count": groupByLabel("player-count", members, (model) =>
      playersTag(model.playerCount)
    ),
  };
}

/**
 * Every hand-applied tag type and tag with its machines (spec §11). A tag's
 * machines come from the rows applying it, in every presence state.
 */
async function loadHandTags(
  tx: DbTransaction
): Promise<{ types: HandTagType[]; tags: HandTag[] }> {
  const [typeRows, tagRows, memberRows] = await Promise.all([
    tx
      .select({
        id: tagTypes.id,
        slug: tagTypes.slug,
        name: tagTypes.name,
        exclusive: tagTypes.exclusive,
      })
      .from(tagTypes),
    tx
      .select({
        id: tags.id,
        typeId: tags.tagTypeId,
        slug: tags.slug,
        name: tags.name,
      })
      .from(tags),
    tx
      .select({
        tagId: machineTags.tagId,
        id: machines.id,
        initials: machines.initials,
        name: machines.name,
        presenceStatus: machines.presenceStatus,
      })
      .from(machineTags)
      .innerJoin(machines, eq(machines.id, machineTags.machineId))
      .orderBy(asc(machines.name)),
  ]);

  const membersByTag = new Map<string, CollectionMachine[]>();
  for (const { tagId, ...machine } of memberRows) {
    const list = membersByTag.get(tagId);
    if (list) list.push(machine);
    else membersByTag.set(tagId, [machine]);
  }
  const types = typeRows.map((row): HandTagType => ({
    ...row,
    href: handTagTypeHref(row.slug),
  }));
  const typeSlugs = new Map(types.map((type) => [type.id, type.slug]));
  return {
    types,
    tags: tagRows.map((row): HandTag => ({
      kind: "hand",
      id: row.id,
      typeId: row.typeId,
      slug: row.slug,
      name: row.name,
      href: handTagHref(
        row.typeId === null ? null : (typeSlugs.get(row.typeId) ?? null),
        row.slug
      ),
      machines: membersByTag.get(row.id) ?? [],
      machineCount: countNotRemoved(membersByTag.get(row.id) ?? []),
    })),
  };
}

async function loadTagGroups(tx: DbTransaction): Promise<TagGroup[]> {
  const [automatic, hand] = await Promise.all([
    loadAutomaticTags(tx),
    loadHandTags(tx),
  ]);
  return buildTagGroups(automatic, hand.types, hand.tags);
}

/**
 * Request-deduped: a tag page's layout and its Machine View both need the tags,
 * and each read scans every machine. `cache()` keys on the `tx` argument, so
 * reads in different transactions stay separate (CORE-PERF-001).
 */
const loadTagGroupsCached = cache(loadTagGroups);

/** Every tag group in browse order (spec 7.3, 11.13–11.14). */
export function listTags(tx: DbTransaction = db): Promise<TagGroup[]> {
  return loadTagGroupsCached(tx);
}

/** The automatic tag at `type`/`slug`, or null when no machine carries it. */
export async function getTag(
  tx: DbTransaction,
  type: TagTypeId,
  slug: string
): Promise<AutomaticTag | null> {
  for (const group of await listTags(tx)) {
    if (group.kind !== "automatic" || group.type.id !== type) continue;
    return group.tags.find((tag) => tag.slug === slug) ?? null;
  }
  return null;
}

/** A tag found from its page address, with the group it is listed in. */
export type ResolvedTag =
  | {
      tag: AutomaticTag;
      group: Extract<TagGroup, { kind: "automatic" }>;
    }
  | { tag: HandTag; group: HandTagGroup };

function findHandTag(
  groups: readonly TagGroup[],
  matches: (tag: HandTag) => boolean
): ResolvedTag | null {
  for (const group of groups) {
    if (group.kind === "automatic") continue;
    const tag = group.tags.find(matches);
    if (tag) return { tag, group };
  }
  return null;
}

/**
 * The id of the tag a merged tag's slug now leads to, or null when no merged
 * tag had it (spec 11.19). Merging repoints older aliases, so this is always
 * a tag that exists.
 */
export async function resolveTagSlugAlias(
  tx: DbTransaction,
  slug: string
): Promise<string | null> {
  const [row] = await tx
    .select({ tagId: tagSlugAliases.tagId })
    .from(tagSlugAliases)
    .where(eq(tagSlugAliases.slug, slug));
  return row?.tagId ?? null;
}

/**
 * The tag each of `slugs` was merged into, by slug (spec 11.19), in one read;
 * a slug that leads nowhere is absent.
 */
export async function resolveTagSlugAliases(
  tx: DbTransaction,
  slugs: readonly string[]
): Promise<Map<string, string>> {
  if (slugs.length === 0) return new Map();
  const rows = await tx
    .select({ slug: tagSlugAliases.slug, tagId: tagSlugAliases.tagId })
    .from(tagSlugAliases)
    .where(inArray(tagSlugAliases.slug, [...slugs]));
  return new Map(rows.map((row) => [row.slug, row.tagId]));
}

/**
 * The tag at `/c/tags/<typeSegment>/<slug>`, or null when there is none. An
 * automatic tag exists only while a machine carries it (spec 7.3). A
 * hand-applied tag's slug is unique on its own, so it resolves whatever the
 * type segment says, and a merged tag's slug resolves to the tag it was
 * merged into; the caller redirects when `tag.href` is not the address it was
 * reached by.
 */
export async function resolveTag(
  tx: DbTransaction,
  typeSegment: string,
  slug: string
): Promise<ResolvedTag | null> {
  const groups = await listTags(tx);
  if (isTagTypeId(typeSegment)) {
    for (const group of groups) {
      if (group.kind !== "automatic" || group.type.id !== typeSegment) continue;
      const tag = group.tags.find((candidate) => candidate.slug === slug);
      if (tag) return { tag, group };
    }
  }
  // A hand-applied tag reached under any other segment, including an
  // automatic type's, is still that tag; the page redirects to its address.
  const found = findHandTag(groups, (tag) => tag.slug === slug);
  if (found) return found;
  // A merged tag's slug leads to the tag it was merged into (11.19).
  const aliasedId = await resolveTagSlugAlias(tx, slug);
  return aliasedId === null
    ? null
    : findHandTag(groups, (tag) => tag.id === aliasedId);
}

/** The machine fields a page needs to read its own tags (spec 7.4). */
export interface MachineTagSource {
  id: string;
  pinballmapMachineId: number | null;
  pinballmapExcluded: boolean;
  manufacturer: string | null;
  type: OpdbMachine["type"] | null;
  display: OpdbMachine["display"] | null;
  playerCount: OpdbMachine["playerCount"] | null;
  pinballmapTitle: {
    manufacturer: string | null;
    opdbId: string | null;
  } | null;
}

/**
 * The OPDB id whose stored record gives a machine its Type, Display and Player
 * Count tags, or null when its model facts come from its own columns or it has
 * none (spec 9.1).
 */
export function machineTagOpdbId(
  machine: Pick<
    MachineTagSource,
    "pinballmapMachineId" | "pinballmapExcluded" | "pinballmapTitle"
  >
): string | null {
  if (machine.pinballmapExcluded || machine.pinballmapMachineId === null) {
    return null;
  }
  return machine.pinballmapTitle?.opdbId ?? null;
}

/** Reads one OPDB record, or null when none is stored. */
export type ReadOpdbRecord = (opdbId: string) => Promise<OpdbMachine | null>;

/**
 * A machine's hand-applied tags in browse order (spec 11.14): tag types by
 * name, then tags with no type, and within a group the tags that have machines
 * (Removed ones do not count, spec 7.9) before those without, by name.
 */
async function loadMachineHandTags(
  tx: DbTransaction,
  machineId: string
): Promise<MachineTag[]> {
  const memberTags = alias(machineTags, "member_tags");
  const memberMachines = alias(machines, "member_machines");
  const rows = await tx
    .select({
      id: tags.id,
      typeId: tags.tagTypeId,
      slug: tags.slug,
      name: tags.name,
      typeSlug: tagTypes.slug,
      typeName: tagTypes.name,
      machineCount: sql<number>`(${tx
        .select({ count: sql<number>`count(*)::int` })
        .from(memberTags)
        .innerJoin(memberMachines, eq(memberMachines.id, memberTags.machineId))
        .where(
          and(
            eq(memberTags.tagId, tags.id),
            ne(memberMachines.presenceStatus, "removed")
          )
        )})`,
    })
    .from(machineTags)
    .innerJoin(tags, eq(tags.id, machineTags.tagId))
    .leftJoin(tagTypes, eq(tagTypes.id, tags.tagTypeId))
    .where(eq(machineTags.machineId, machineId));

  return [...rows]
    .sort(
      (left, right) =>
        // Typed groups by type name, the untyped group last.
        Number(left.typeName === null) - Number(right.typeName === null) ||
        compareTagNames(left.typeName ?? "", right.typeName ?? "") ||
        Number(left.machineCount === 0) - Number(right.machineCount === 0) ||
        compareTagNames(left.name, right.name)
    )
    .map((row): MachineTag => ({
      kind: "hand",
      id: row.id,
      typeId: row.typeId,
      slug: row.slug,
      name: row.name,
      href: handTagHref(row.typeSlug, row.slug),
    }));
}

/**
 * Every tag a machine belongs to, in browse order (spec 7.4, 11.14), read for
 * that machine alone: its hand-applied tags, one scan of every machine's
 * manufacturer, and its OPDB record. The three reads are independent and run
 * together. The result is what `listTags` gives for the machine, without
 * loading every machine, tag and OPDB record in the catalog; a test holds the
 * two equal.
 *
 * `readOpdbRecord` lets a page share the record read with its credits.
 */
export async function getTagsForMachine(
  tx: DbTransaction,
  machine: MachineTagSource,
  readOpdbRecord: ReadOpdbRecord = async (opdbId) =>
    (await getOpdbRecords(tx, [opdbId])).get(opdbId) ?? null
): Promise<MachineTag[]> {
  const opdbId = machineTagOpdbId(machine);
  const [manufacturerSources, handTagList, record] = await Promise.all([
    tx.query.machines.findMany({
      columns: {
        id: true,
        manufacturer: true,
        pinballmapMachineId: true,
        pinballmapExcluded: true,
      },
      with: { pinballmapTitle: { columns: { manufacturer: true } } },
    }),
    loadMachineHandTags(tx, machine.id),
    opdbId === null ? Promise.resolve(null) : readOpdbRecord(opdbId),
  ]);

  // The CHECK `machines_manual_model_requires_excluded` keeps the hand-entered
  // columns null on any other machine, so the two sources never both apply.
  const model: ModelFacts | null = machine.pinballmapExcluded
    ? {
        type: machine.type,
        display: machine.display,
        playerCount: machine.playerCount,
      }
    : record;

  // A manufacturer tag's name and address depend on every machine's spelling
  // (spec 8.3-8.4), so it is grouped over all of them.
  const manufacturerGroup = groupManufacturerTags(
    manufacturerSources.map((source) => ({
      manufacturer: getCurrentManufacturer(source),
      self: source.id === machine.id,
    }))
  ).find((group) => group.machines.some((member) => member.self));

  const labels: { type: TagTypeId; label: TagLabel | null }[] = [
    { type: "type", label: model === null ? null : typeTag(model.type) },
    {
      type: "display",
      label: model === null ? null : displayTag(model.display),
    },
    {
      type: "player-count",
      label: model === null ? null : playersTag(model.playerCount),
    },
  ];
  const automatic: MachineTag[] = [
    ...(manufacturerGroup === undefined
      ? []
      : [
          {
            kind: "automatic" as const,
            type: "manufacturer" as const,
            slug: manufacturerGroup.slug,
            name: manufacturerGroup.name,
            href: tagHref("manufacturer", manufacturerGroup.slug),
          },
        ]),
    ...labels.flatMap(({ type, label }): MachineTag[] =>
      label === null
        ? []
        : [
            {
              kind: "automatic",
              type,
              slug: label.slug,
              name: label.name,
              href: tagHref(type, label.slug),
            },
          ]
    ),
  ];
  return [...automatic, ...handTagList];
}

/**
 * The machines offered on a hand-applied tag's Edit machines dialog,
 * alphabetical. Removed machines are left out, except ones already carrying
 * the tag, the same rule a Collection's machine choice follows (spec 2.7).
 */
export function getTagPickerMachines(
  tagId: string,
  tx: DbTransaction = db
): Promise<PickerMachine[]> {
  return tx.query.machines.findMany({
    where: or(
      machineNotRemoved(),
      inArray(
        machines.id,
        tx
          .select({ id: machineTags.machineId })
          .from(machineTags)
          .where(eq(machineTags.tagId, tagId))
      )
    ),
    columns: { id: true, initials: true, name: true },
    orderBy: [asc(machines.name)],
  });
}
