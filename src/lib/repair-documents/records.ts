import "server-only";

import { and, eq, isNotNull } from "drizzle-orm";
import type { DbTransaction } from "~/server/db";
import {
  machines,
  pinballmapCatalog,
  repairDocuments,
} from "~/server/db/schema";
import { fetchRepairDocuments } from "./kineticist";
import { compareRepairDocuments, type RepairDocument } from "./types";

/** 7 bound params per row keeps a 1,000-row chunk far under Postgres' 65,535. */
const INSERT_CHUNK = 1_000;

/**
 * Replace the stored list with what Kineticist lists now, for every game the
 * collection has a machine of. Returns the number of rows stored.
 *
 * The reads happen before the write transaction opens (CORE-ARCH-011) and
 * throw unless every game was read in full, so a bad refresh changes nothing
 * (spec 2.4). The delete and the inserts share one transaction, which is how a
 * document removed from Kineticist disappears here too (spec 2.3).
 */
export async function refreshRepairDocuments(
  tx: DbTransaction,
  apiKey: string
): Promise<number> {
  const models = await tx
    .selectDistinct({ opdbId: pinballmapCatalog.opdbId })
    .from(machines)
    .innerJoin(
      pinballmapCatalog,
      eq(machines.pinballmapMachineId, pinballmapCatalog.pinballmapMachineId)
    )
    .where(isNotNull(pinballmapCatalog.opdbId));
  // One id per OPDB game: `GweeP-Ml9pZ-ARZoY` and `GweeP-MW95j` share a list.
  const games = new Map(
    models.flatMap(({ opdbId }) =>
      opdbId === null ? [] : [[opdbId.split("-")[0], opdbId] as const]
    )
  );
  if (games.size === 0) return 0;

  const rows = await fetchRepairDocuments(apiKey, [...games.values()]);
  if (rows.length === 0) {
    throw new Error("Kineticist listed no documents; keeping the stored list");
  }
  const refreshedAt = new Date();
  await tx.transaction(async (write) => {
    await write.delete(repairDocuments);
    for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
      await write
        .insert(repairDocuments)
        .values(
          rows
            .slice(i, i + INSERT_CHUNK)
            .map((row) => ({ ...row, refreshedAt }))
        )
        .onConflictDoNothing();
    }
  });
  return rows.length;
}

/**
 * The repair documents for a machine's exact model, in display order (spec
 * 2.6, 3.3). Empty when its title has no OPDB id (spec 2.8).
 */
export async function getRepairDocuments(
  tx: DbTransaction,
  machineInitials: string
): Promise<RepairDocument[]> {
  const rows = await tx
    .select({
      fileId: repairDocuments.fileId,
      name: repairDocuments.name,
      kind: repairDocuments.kind,
      format: repairDocuments.format,
      sizeBytes: repairDocuments.sizeBytes,
    })
    .from(machines)
    .innerJoin(
      pinballmapCatalog,
      eq(machines.pinballmapMachineId, pinballmapCatalog.pinballmapMachineId)
    )
    .innerJoin(
      repairDocuments,
      eq(pinballmapCatalog.opdbId, repairDocuments.opdbId)
    )
    .where(eq(machines.initials, machineInitials));
  return rows.sort(compareRepairDocuments);
}

/**
 * The OPDB id to open one of a machine's documents by, or null when the
 * document isn't listed for that machine. Checking the stored list first means
 * nobody can use PinPoint's key to fetch a ROM or anything else unlisted.
 */
export async function findRepairDocumentModel(
  tx: DbTransaction,
  machineInitials: string,
  fileId: string
): Promise<string | null> {
  const [row] = await tx
    .select({ opdbId: repairDocuments.opdbId })
    .from(machines)
    .innerJoin(
      pinballmapCatalog,
      eq(machines.pinballmapMachineId, pinballmapCatalog.pinballmapMachineId)
    )
    .innerJoin(
      repairDocuments,
      eq(pinballmapCatalog.opdbId, repairDocuments.opdbId)
    )
    .where(
      and(
        eq(machines.initials, machineInitials),
        eq(repairDocuments.fileId, fileId)
      )
    )
    .limit(1);
  return row?.opdbId ?? null;
}
