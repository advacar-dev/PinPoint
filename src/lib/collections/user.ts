import { asc, eq, inArray, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db, type DbTransaction } from "~/server/db";
import {
  collections,
  collectionMachines,
  machines,
  userProfiles,
} from "~/server/db/schema";
import type { ProseMirrorDoc } from "~/lib/tiptap/types";
import { machineNotRemoved } from "~/lib/machines/queries";
import type { CollectionMachine } from "./types";

export interface UserCollection {
  id: string;
  name: string;
  description: ProseMirrorDoc | null;
  owner: { id: string; name: string };
  machines: CollectionMachine[];
}

const uuidSchema = z.uuid();

/**
 * Read a collection, its owner, and its machine identities in one query, so a
 * page waits on one round trip for the collection rather than three. The owner
 * and each member machine come from joins; a collection with no machines still
 * returns its one row, with the machine columns null. Machines sort by name as
 * the picker and tabs expect. Overview enrichments are loaded by Machine View
 * only when the active view requires them.
 */
async function selectCollection(
  tx: DbTransaction,
  where: SQL
): Promise<UserCollection | null> {
  const rows = await tx
    .select({
      id: collections.id,
      name: collections.name,
      description: collections.description,
      ownerId: userProfiles.id,
      ownerName: userProfiles.name,
      machineId: machines.id,
      machineInitials: machines.initials,
      machineName: machines.name,
      machinePresenceStatus: machines.presenceStatus,
    })
    .from(collections)
    .innerJoin(userProfiles, eq(userProfiles.id, collections.ownerId))
    .leftJoin(
      collectionMachines,
      eq(collectionMachines.collectionId, collections.id)
    )
    .leftJoin(machines, eq(machines.id, collectionMachines.machineId))
    .where(where)
    .orderBy(asc(machines.name), asc(machines.initials));

  const first = rows[0];
  if (first === undefined) return null;
  const members: CollectionMachine[] = [];
  for (const row of rows) {
    if (
      row.machineId === null ||
      row.machineInitials === null ||
      row.machineName === null ||
      row.machinePresenceStatus === null
    ) {
      continue;
    }
    members.push({
      id: row.machineId,
      initials: row.machineInitials,
      name: row.machineName,
      presenceStatus: row.machinePresenceStatus,
    });
  }
  return {
    id: first.id,
    name: first.name,
    description: first.description ?? null,
    owner: { id: first.ownerId, name: first.ownerName },
    machines: members,
  };
}

/**
 * Resolve a user-created collection by its canonical id.
 *
 * Pure data — authorization lives in ./access + the route loader. A raw id is
 * NOT a capability: the loader only grants access to the owner/admin, so this
 * returning a row does not by itself imply the caller may see it.
 *
 * Returns null when the id is malformed or no such collection exists.
 */
export async function getCollection(
  tx: DbTransaction = db,
  collectionId: string
): Promise<UserCollection | null> {
  if (!uuidSchema.safeParse(collectionId).success) return null;

  return selectCollection(tx, eq(collections.id, collectionId));
}

/**
 * Resolve a collection by its view-share token (Wave 0b, PP-wqit.2).
 *
 * Unlike the id, the token IS the capability: a caller presenting a valid,
 * non-null token has been granted anonymous read access by the owner. The
 * loader maps a hit to read-only access and a miss to notFound().
 *
 * Returns null for an empty token or no match. (A null `view_token` column
 * means sharing is off; `eq(view_token, "")` / a random string simply won't
 * match, so disabled collections are never reachable by token.)
 */
export async function getCollectionByViewToken(
  tx: DbTransaction = db,
  token: string
): Promise<UserCollection | null> {
  if (token.length === 0) return null;

  return selectCollection(tx, eq(collections.viewToken, token));
}

/**
 * Load a collection's view-share capability token on its own. Callers MUST
 * gate this behind `canManageCollection` (owner-only) so non-owners, exports,
 * and print routes never select `collections.view_token` over the wire.
 */
export async function getCollectionViewToken(
  tx: DbTransaction = db,
  collectionId: string
): Promise<string | null> {
  if (!uuidSchema.safeParse(collectionId).success) return null;

  const row = await tx.query.collections.findFirst({
    where: eq(collections.id, collectionId),
    columns: { viewToken: true },
  });
  return row?.viewToken ?? null;
}

export interface PickerMachine {
  id: string;
  initials: string;
  name: string;
}

/**
 * The machines offered when choosing a Collection's machines, alphabetical.
 * Removed machines are left out, except ones already in `collectionId`
 * (collections-and-tags 2.7). Pass null for a Collection not yet created.
 */
export async function getCollectionPickerMachines(
  tx: DbTransaction,
  collectionId: string | null
): Promise<PickerMachine[]> {
  const where =
    collectionId === null
      ? machineNotRemoved()
      : or(
          machineNotRemoved(),
          inArray(
            machines.id,
            tx
              .select({ id: collectionMachines.machineId })
              .from(collectionMachines)
              .where(eq(collectionMachines.collectionId, collectionId))
          )
        );
  return tx.query.machines.findMany({
    where,
    columns: { id: true, initials: true, name: true },
    orderBy: [asc(machines.name)],
  });
}
