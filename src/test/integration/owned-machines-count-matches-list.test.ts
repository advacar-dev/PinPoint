import { describe, expect, it, vi } from "vitest";
import { asDbOrTx, getTestDb, setupTestDb } from "~/test/setup/pglite";
import { createTestMachine, createTestUser } from "~/test/helpers/factories";
import { machines, userProfiles } from "~/server/db/schema";
import { VALID_MACHINE_PRESENCE_STATUSES } from "~/lib/machines/presence";

vi.mock("~/server/db", async () => {
  const { getTestDb } = await import("~/test/setup/pglite");
  return { db: await getTestDb() };
});

const { ownerMachinesHref } = await import("~/lib/machines/links");
const { loadMachineViewFromDatabase } =
  await import("~/lib/machines/view/queries");
const { getOwnedMachineCount } = await import("~/lib/collections/list");
const { getCappedOwnedMachines } = await import("~/lib/profiles/queries");
const { getUnifiedUsers } = await import("~/lib/users/queries");

/**
 * Every "owned machines" count beside a link to the person's machines must
 * equal the list that link opens (collections-and-tags §6.4).
 */
describe("owned machines count matches the list its link opens", () => {
  setupTestDb();

  async function openedListCount(ownerId: string): Promise<number> {
    const db = await getTestDb();
    const url = new URL(ownerMachinesHref(ownerId), "http://localhost");
    const result = await loadMachineViewFromDatabase(asDbOrTx(db), {
      scope: { kind: "all" },
      preset: "machines",
      viewerId: null,
      searchParams: url.searchParams,
    });
    return result.totalCount;
  }

  it("agrees when machines span every presence state", async () => {
    const db = await getTestDb();
    const owner = createTestUser({ firstName: "Ann", lastName: "Owner" });
    await db.insert(userProfiles).values(owner);
    await db.insert(machines).values(
      VALID_MACHINE_PRESENCE_STATUSES.map((presenceStatus, index) =>
        createTestMachine({
          initials: `P${index}`,
          name: `Machine ${presenceStatus}`,
          ownerId: owner.id,
          presenceStatus,
        })
      )
    );

    const capped = await getCappedOwnedMachines(owner.id);
    expect(capped.total).toBe(VALID_MACHINE_PRESENCE_STATUSES.length - 1);
    expect(await getOwnedMachineCount(asDbOrTx(db), owner.id)).toBe(
      capped.total
    );
    expect(await openedListCount(owner.id)).toBe(capped.total);
    // The admin Users page's per-person count.
    const listed = (await getUnifiedUsers()).find((u) => u.id === owner.id);
    expect(listed?.machineCount).toBe(capped.total);
  });

  it("opens a non-empty list for an owner whose machines are all off the floor", async () => {
    const db = await getTestDb();
    const owner = createTestUser({ firstName: "Bo", lastName: "Loaner" });
    await db.insert(userProfiles).values(owner);
    await db.insert(machines).values(
      (["off_the_floor", "on_loan"] as const).map((presenceStatus, index) =>
        createTestMachine({
          initials: `L${index}`,
          name: `Loaner ${index}`,
          ownerId: owner.id,
          presenceStatus,
        })
      )
    );

    expect((await getCappedOwnedMachines(owner.id)).total).toBe(2);
    expect(await openedListCount(owner.id)).toBe(2);
  });
});
