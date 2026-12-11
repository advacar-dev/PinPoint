import { describe, expect, it, vi } from "vitest";
import { asDbOrTx, getTestDb, setupTestDb } from "~/test/setup/pglite";
import { createTestMachine, createTestUser } from "~/test/helpers/factories";
import {
  collectionCollaborators,
  collectionMachines,
  collections,
  machines,
  machineTags,
  tags,
  userProfiles,
} from "~/server/db/schema";
import { VALID_MACHINE_PRESENCE_STATUSES } from "~/lib/machines/presence";
import type { MachineViewScope } from "~/lib/types";

vi.mock("~/server/db", async () => {
  const { getTestDb } = await import("~/test/setup/pglite");
  return { db: await getTestDb() };
});

const { countedGroupHref } = await import("~/lib/machines/links");
const { loadMachineViewFromDatabase } =
  await import("~/lib/machines/view/queries");
const { getMyCollections, getSharedWithMe } =
  await import("~/lib/collections/list");
const { listTags } = await import("~/lib/tags/tags");

/**
 * Every Collection or tag count beside a link must equal the list that link
 * opens (collections-and-tags 5.2, 7.9).
 */
describe("group count matches the list its link opens", () => {
  setupTestDb();

  async function openedListCount(
    href: string,
    scope: MachineViewScope
  ): Promise<number> {
    const db = await getTestDb();
    const url = new URL(href, "http://localhost");
    const result = await loadMachineViewFromDatabase(asDbOrTx(db), {
      scope,
      preset: "collection",
      viewerId: null,
      searchParams: url.searchParams,
    });
    return result.totalCount;
  }

  async function seedMachinesInEveryPresence(
    ownerId: string
  ): Promise<{ id: string }[]> {
    const db = await getTestDb();
    return db
      .insert(machines)
      .values(
        VALID_MACHINE_PRESENCE_STATUSES.map((presenceStatus, index) =>
          createTestMachine({
            initials: `G${index}`,
            name: `Machine ${presenceStatus}`,
            ownerId,
            presenceStatus,
            pinballmapExcluded: true,
            manufacturer: "Stern",
          })
        )
      )
      .returning({ id: machines.id });
  }

  it("agrees for My Collections and Shared with you when machines span every presence state", async () => {
    const db = await getTestDb();
    const owner = createTestUser({ firstName: "Ann", lastName: "Owner" });
    await db.insert(userProfiles).values(owner);
    const seeded = await seedMachinesInEveryPresence(owner.id);
    const [collection] = await db
      .insert(collections)
      .values({ name: "Everything", ownerId: owner.id })
      .returning();
    if (!collection) throw new Error("seed failed");
    await db.insert(collectionMachines).values(
      seeded.map((machine) => ({
        collectionId: collection.id,
        machineId: machine.id,
      }))
    );

    const [mine] = await getMyCollections(asDbOrTx(db), owner.id);
    expect(mine?.machineCount).toBe(VALID_MACHINE_PRESENCE_STATUSES.length - 1);
    expect(
      await openedListCount(countedGroupHref(`/c/${collection.id}`), {
        kind: "collection",
        collectionId: collection.id,
      })
    ).toBe(mine?.machineCount);

    const editor = createTestUser({ firstName: "Ed", lastName: "Editor" });
    await db.insert(userProfiles).values(editor);
    await db.insert(collectionCollaborators).values({
      collectionId: collection.id,
      userId: editor.id,
      role: "editor",
    });
    const [shared] = await getSharedWithMe(asDbOrTx(db), editor.id);
    expect(shared?.machineCount).toBe(mine?.machineCount);
  });

  it("agrees for automatic tags", async () => {
    const db = await getTestDb();
    const owner = createTestUser({ firstName: "Ann", lastName: "Owner" });
    await db.insert(userProfiles).values(owner);
    await seedMachinesInEveryPresence(owner.id);

    const tag = (await listTags(asDbOrTx(db)))
      .flatMap((group) => (group.kind === "automatic" ? group.tags : []))
      .find(
        (candidate) =>
          candidate.type === "manufacturer" && candidate.slug === "stern"
      );
    if (!tag) throw new Error("no Stern manufacturer tag");
    expect(tag.machineCount).toBe(VALID_MACHINE_PRESENCE_STATUSES.length - 1);
    expect(
      await openedListCount(countedGroupHref(tag.href), {
        kind: "tag",
        tagType: tag.type,
        slug: tag.slug,
      })
    ).toBe(tag.machineCount);
  });

  it("agrees for hand-applied tags", async () => {
    const db = await getTestDb();
    const owner = createTestUser({ firstName: "Ann", lastName: "Owner" });
    await db.insert(userProfiles).values(owner);
    const seeded = await seedMachinesInEveryPresence(owner.id);
    const [handTag] = await db
      .insert(tags)
      .values({ slug: "front-room", name: "Front room" })
      .returning();
    if (!handTag) throw new Error("seed failed");
    await db.insert(machineTags).values(
      seeded.map((machine) => ({
        machineId: machine.id,
        tagId: handTag.id,
      }))
    );

    const listed = (await listTags(asDbOrTx(db)))
      .flatMap((group) => (group.kind === "automatic" ? [] : group.tags))
      .at(0);
    if (!listed) throw new Error("no hand tag");
    expect(listed.machineCount).toBe(
      VALID_MACHINE_PRESENCE_STATUSES.length - 1
    );
    expect(
      await openedListCount(countedGroupHref(listed.href), {
        kind: "handTag",
        tagId: listed.id,
      })
    ).toBe(listed.machineCount);
  });
});
