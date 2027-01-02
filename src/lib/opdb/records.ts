import "server-only";

import { inArray, notInArray, sql } from "drizzle-orm";
import type { DbTransaction } from "~/server/db";
import { opdbMachines } from "~/server/db/schema";
import { fetchOpdbExport } from "./export";
import { NO_GUIDE_LINKS } from "./guides";
import { machineLevelOpdbId } from "./parse";
import type { OpdbMachine } from "./types";

/** 11 bound params per row keeps a 1,000-row chunk far under Postgres' 65,535. */
const UPSERT_CHUNK = 1_000;

/**
 * Refresh the stored OPDB copy from the daily export. Returns the number of
 * rows written.
 *
 * The download happens before the write transaction opens (CORE-ARCH-011).
 * All rows are upserted in one transaction and never deleted, so a failed
 * refresh leaves the previous data in place, and an entry OPDB later drops
 * keeps its last known values rather than silently losing its tags. Its guide
 * links are the exception: a link OPDB no longer lists goes away (spec
 * rules-and-guides 2.3).
 */
export async function refreshOpdbRecords(tx: DbTransaction): Promise<number> {
  const machines = await fetchOpdbExport();
  const refreshedAt = new Date();
  // One transaction across the chunks, so a failure partway leaves every row
  // at its previous values rather than a mix of old and new.
  await tx.transaction(async (write) => {
    for (let i = 0; i < machines.length; i += UPSERT_CHUNK) {
      const chunk = machines
        .slice(i, i + UPSERT_CHUNK)
        .map((m) => ({ ...m, refreshedAt }));
      await write
        .insert(opdbMachines)
        .values(chunk)
        .onConflictDoUpdate({
          target: opdbMachines.opdbId,
          set: {
            name: sql`excluded.name`,
            type: sql`excluded.type`,
            display: sql`excluded.display`,
            playerCount: sql`excluded.player_count`,
            people: sql`excluded.people`,
            pinballPrimerUrl: sql`excluded.pinball_primer_url`,
            pinballCardsUrl: sql`excluded.pinball_cards_url`,
            bobsGuideUrl: sql`excluded.bobs_guide_url`,
            rulesheetUrl: sql`excluded.rulesheet_url`,
            refreshedAt: sql`excluded.refreshed_at`,
          },
        });
    }
    await write
      .update(opdbMachines)
      .set(NO_GUIDE_LINKS)
      .where(
        notInArray(
          opdbMachines.opdbId,
          machines.map((m) => m.opdbId)
        )
      );
  });
  return machines.length;
}

/**
 * Stored OPDB records for a set of OPDB IDs, keyed by the ID asked for.
 *
 * An alias ID the copy does not hold falls back to its machine-level record:
 * an alias is a variant of that machine and shares its type, display, player
 * count and credits. An ID with no record either way is absent from the map.
 */
export async function getOpdbRecords(
  tx: DbTransaction,
  opdbIds: readonly string[]
): Promise<Map<string, OpdbMachine>> {
  if (opdbIds.length === 0) return new Map();
  const lookupIds = [
    ...new Set(opdbIds.flatMap((id) => [id, machineLevelOpdbId(id)])),
  ];
  const rows = await tx
    .select({
      opdbId: opdbMachines.opdbId,
      name: opdbMachines.name,
      type: opdbMachines.type,
      display: opdbMachines.display,
      playerCount: opdbMachines.playerCount,
      people: opdbMachines.people,
      pinballPrimerUrl: opdbMachines.pinballPrimerUrl,
      pinballCardsUrl: opdbMachines.pinballCardsUrl,
      bobsGuideUrl: opdbMachines.bobsGuideUrl,
      rulesheetUrl: opdbMachines.rulesheetUrl,
    })
    .from(opdbMachines)
    .where(inArray(opdbMachines.opdbId, lookupIds));
  const byId = new Map(rows.map((row) => [row.opdbId, row]));

  const result = new Map<string, OpdbMachine>();
  for (const id of opdbIds) {
    const record = byId.get(id) ?? byId.get(machineLevelOpdbId(id));
    if (record) result.set(id, record);
  }
  return result;
}
