import { cache } from "react";
import { and, asc, count, eq, isNotNull, or } from "drizzle-orm";
import { db, type DbTransaction } from "~/server/db";
import {
  assertRowsOwnership,
  ownershipValuesMatch,
} from "~/server/db/response-integrity";
import {
  collections,
  collectionMachines,
  machines,
  collectionCollaborators,
  userProfiles,
} from "~/server/db/schema";
import { machineNotRemoved } from "~/lib/machines/queries";

export interface CollectionListItem {
  id: string;
  name: string;
  machineCount: number;
}

export interface SharedCollectionListItem {
  id: string;
  name: string;
  machineCount: number;
  ownerName: string;
}

// Machine counts leave out Removed machines (collections-and-tags 5.2).
export async function getMyCollections(
  tx: DbTransaction = db,
  ownerId: string
): Promise<CollectionListItem[]> {
  const rows = await tx
    .select({
      id: collections.id,
      name: collections.name,
      ownerId: collections.ownerId,
      machineCount: count(machines.id),
    })
    .from(collections)
    .leftJoin(
      collectionMachines,
      eq(collectionMachines.collectionId, collections.id)
    )
    .leftJoin(
      machines,
      and(eq(machines.id, collectionMachines.machineId), machineNotRemoved())
    )
    .where(eq(collections.ownerId, ownerId))
    .groupBy(collections.id, collections.name, collections.ownerId)
    .orderBy(asc(collections.name));
  assertRowsOwnership("collections.getMyCollections", rows, { ownerId });
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    machineCount: Number(r.machineCount),
  }));
}

/**
 * Count the machines owned by `ownerId`, leaving out Removed ones (PP-s363).
 * A dedicated count rather than loading every owned machine.
 */
export async function getOwnedMachineCount(
  tx: DbTransaction = db,
  ownerId: string
): Promise<number> {
  const [row] = await tx
    .select({ value: count() })
    .from(machines)
    .where(and(eq(machines.ownerId, ownerId), machineNotRemoved()));
  return Number(row?.value ?? 0);
}

/**
 * Collections where `userId` is an editor collaborator (PP-wqit.7) — the
 * "Shared with you" group. Excludes collections the user owns (those are the
 * "Your collections" group from getMyCollections). Carries the owner's name for
 * the row subtitle.
 */
export async function getSharedWithMe(
  tx: DbTransaction = db,
  userId: string
): Promise<SharedCollectionListItem[]> {
  const rows = await tx
    .select({
      id: collections.id,
      name: collections.name,
      ownerName: userProfiles.name,
      collaboratorUserId: collectionCollaborators.userId,
      collaboratorRole: collectionCollaborators.role,
      machineCount: count(machines.id),
    })
    .from(collectionCollaborators)
    .innerJoin(
      collections,
      eq(collections.id, collectionCollaborators.collectionId)
    )
    .innerJoin(userProfiles, eq(userProfiles.id, collections.ownerId))
    .leftJoin(
      collectionMachines,
      eq(collectionMachines.collectionId, collections.id)
    )
    .leftJoin(
      machines,
      and(eq(machines.id, collectionMachines.machineId), machineNotRemoved())
    )
    .where(
      and(
        eq(collectionCollaborators.userId, userId),
        eq(collectionCollaborators.role, "editor")
      )
    )
    .groupBy(
      collections.id,
      collections.name,
      userProfiles.name,
      collectionCollaborators.userId,
      collectionCollaborators.role
    )
    .orderBy(asc(collections.name));
  assertRowsOwnership("collections.getSharedWithMe", rows, {
    collaboratorUserId: userId,
    collaboratorRole: "editor",
  });
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    machineCount: Number(r.machineCount),
    ownerName: r.ownerName,
  }));
}

/**
 * My Collections by id and name (collections-and-tags 5.1): the ones `userId`
 * owns or is an Editor of, by name. Nothing for an anonymous visitor (5.5).
 * Request-deduped: a list's Saved Views and the list itself both read it.
 */
export const getMyCollectionOptions = cache(
  async (
    tx: DbTransaction,
    userId: string | null
  ): Promise<{ id: string; name: string }[]> => {
    if (userId === null) return [];
    const rows = await tx
      .select({
        id: collections.id,
        name: collections.name,
        ownerId: collections.ownerId,
        collaboratorUserId: collectionCollaborators.userId,
      })
      .from(collections)
      .leftJoin(
        collectionCollaborators,
        and(
          eq(collectionCollaborators.collectionId, collections.id),
          eq(collectionCollaborators.userId, userId),
          eq(collectionCollaborators.role, "editor")
        )
      )
      .where(
        or(
          eq(collections.ownerId, userId),
          isNotNull(collectionCollaborators.userId)
        )
      )
      .orderBy(asc(collections.name), asc(collections.id));
    assertRowsOwnership(
      "collections.getMyCollectionOptions",
      rows,
      (row) =>
        ownershipValuesMatch(row.ownerId, userId) ||
        ownershipValuesMatch(row.collaboratorUserId, userId)
    );
    return rows.map(({ id, name }) => ({ id, name }));
  }
);
