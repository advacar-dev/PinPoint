import { expect } from "vitest";
import type { DbTransaction } from "~/server/db";
import type { MachineTagSource } from "~/lib/tags/tags";

/** A machine row with the fields `getTagsForMachine` reads. */
export async function loadMachineTagSource(
  tx: DbTransaction,
  machineId: string
): Promise<MachineTagSource> {
  const machine = await tx.query.machines.findFirst({
    where: (row, { eq }) => eq(row.id, machineId),
    columns: {
      id: true,
      pinballmapMachineId: true,
      pinballmapExcluded: true,
      manufacturer: true,
      type: true,
      display: true,
      playerCount: true,
    },
    with: {
      pinballmapTitle: { columns: { manufacturer: true, opdbId: true } },
    },
  });
  if (!machine) throw new Error(`No machine ${machineId}`);
  return machine;
}

/** The machine's tags as `getTagsForMachine` reads them. */
export async function tagsOfMachine(tx: DbTransaction, machineId: string) {
  const { getTagsForMachine } = await import("~/lib/tags/tags");
  return getTagsForMachine(tx, await loadMachineTagSource(tx, machineId));
}

/**
 * Hold `getTagsForMachine` to the whole-catalog answer: for every machine, the
 * tags `listTags` assigns it, in the same order. The machine page reads one
 * machine's tags directly; this is what keeps that read from drifting from the
 * browse.
 */
export async function expectTagsMatchCatalog(tx: DbTransaction) {
  const { listTags } = await import("~/lib/tags/tags");
  const groups = await listTags(tx);
  const machines = await tx.query.machines.findMany({ columns: { id: true } });
  expect(machines.length).toBeGreaterThan(0);
  for (const { id } of machines) {
    const fromCatalog = groups.flatMap((group) =>
      group.tags
        .filter((tag) => tag.machines.some((machine) => machine.id === id))
        .map((tag) =>
          tag.kind === "automatic"
            ? {
                kind: tag.kind,
                type: tag.type,
                slug: tag.slug,
                name: tag.name,
                href: tag.href,
              }
            : {
                kind: tag.kind,
                id: tag.id,
                typeId: tag.typeId,
                slug: tag.slug,
                name: tag.name,
                href: tag.href,
              }
        )
    );
    expect(await tagsOfMachine(tx, id)).toEqual(fromCatalog);
  }
}
