import "server-only";

import { eq, inArray } from "drizzle-orm";

import { db } from "~/server/db";
import { machines } from "~/server/db/schema";

import type { PbmIcIntent } from "./insider-connected";
import type { PbmSiblingInput } from "./listing-state";

/** One cabinet sharing a Pinball Map catalog title, as coverage reads it. */
export type SameTitleMachine = PbmSiblingInput & {
  icIntent: PbmIcIntent | null;
};

/**
 * Every cabinet sharing this catalog title, which decides Pinball Map coverage
 * (pinballmap spec §1, 4.7): coverage is what separates Covered (quiet) from
 * Lingering (out of sync). The machine Info and Manage tabs and the MCP
 * `get_machine` block all read it. Small by construction: the group is keyed
 * on one catalog title, so it is one cabinet in almost every case and a
 * handful in the worst.
 */
export async function getSameTitleMachines(
  pinballmapMachineId: number
): Promise<SameTitleMachine[]> {
  return db
    .select({
      id: machines.id,
      initials: machines.initials,
      name: machines.name,
      intent: machines.pinballmapIntent,
      icIntent: machines.pinballmapIcIntent,
    })
    .from(machines)
    .where(eq(machines.pinballmapMachineId, pinballmapMachineId));
}

/**
 * {@link getSameTitleMachines} for many titles at once, keyed by catalog title:
 * one query for a whole page of machines rather than one per title. A title no
 * cabinet carries is absent from the map.
 */
export async function getSameTitleMachinesByTitle(
  pinballmapMachineIds: readonly number[]
): Promise<Map<number, SameTitleMachine[]>> {
  if (pinballmapMachineIds.length === 0) return new Map();
  const rows = await db
    .select({
      titleId: machines.pinballmapMachineId,
      id: machines.id,
      initials: machines.initials,
      name: machines.name,
      intent: machines.pinballmapIntent,
      icIntent: machines.pinballmapIcIntent,
    })
    .from(machines)
    .where(inArray(machines.pinballmapMachineId, [...pinballmapMachineIds]));
  const byTitle = new Map<number, SameTitleMachine[]>();
  for (const { titleId, ...sibling } of rows) {
    if (titleId === null) continue;
    const group = byTitle.get(titleId) ?? [];
    group.push(sibling);
    byTitle.set(titleId, group);
  }
  return byTitle;
}
