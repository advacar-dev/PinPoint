/**
 * Tag and Collection filters on the Machines and Issues lists
 * (collections-and-tags §12): the 12.3 matching rule, an issue matching
 * through its machine, value resolution across rename, merge, and delete
 * (12.5), and the Collection filter offering only the viewer's My
 * Collections (12.4), enforced on the server.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { asDbOrTx, getTestDb, setupTestDb } from "~/test/setup/pglite";
import {
  createTestIssue,
  createTestMachine,
  createTestUser,
} from "~/test/helpers/factories";
import {
  collectionCollaborators,
  collectionMachines,
  collections,
  issues,
  machines,
  machineTags,
  tagSlugAliases,
  tags,
  tagTypes,
  userProfiles,
} from "~/server/db/schema";

vi.mock("~/server/db", async () => {
  const { getTestDb } = await import("~/test/setup/pglite");
  return { db: await getTestDb() };
});

const { resolveMachineGroupFilters } =
  await import("~/lib/machine-groups/filters");
const { loadMachineViewFromDatabase } =
  await import("~/lib/machines/view/queries");
const { validateIssueViewState } = await import("~/lib/issues/view/queries");
const { parseIssueViewState } = await import("~/lib/issues/view/state");
const { issueFiltersFromState } = await import("~/lib/issues/filters");
const { buildWhereConditions } = await import("~/lib/issues/filters-queries");

describe("Tag and Collection filters (collections-and-tags §12)", () => {
  setupTestDb();

  const viewerId = randomUUID();
  const otherId = randomUUID();
  /** The viewer owns it. */
  const ownedCollectionId = randomUUID();
  /** Another person owns it; the viewer is an Editor. */
  const sharedCollectionId = randomUUID();
  /** Another person owns it; the viewer has no access. */
  const privateCollectionId = randomUUID();
  const ids = {
    AA: randomUUID(),
    BB: randomUUID(),
    CC: randomUUID(),
    DD: randomUUID(),
    EE: randomUUID(),
  };
  let frontRoomId = "";

  /**
   * AA: Front room, Solid State, Stern. BB: Back room, Solid State.
   * CC: Front room, Electromechanical. DD: Solid State, Restored (untyped).
   * EE: For sale (untyped), Removed.
   */
  beforeEach(async () => {
    const db = await getTestDb();
    await db
      .insert(userProfiles)
      .values([
        createTestUser({ id: viewerId, firstName: "Vera", lastName: "Viewer" }),
        createTestUser({ id: otherId, firstName: "Otto", lastName: "Other" }),
      ]);
    const uncataloged = { pinballmapExcluded: true } as const;
    await db.insert(machines).values([
      createTestMachine({
        ...uncataloged,
        id: ids.AA,
        initials: "AA",
        name: "Alpha",
        manufacturer: "Stern",
        type: "ss",
      }),
      createTestMachine({
        ...uncataloged,
        id: ids.BB,
        initials: "BB",
        name: "Beta",
        type: "ss",
      }),
      createTestMachine({
        ...uncataloged,
        id: ids.CC,
        initials: "CC",
        name: "Gamma",
        type: "em",
      }),
      createTestMachine({
        ...uncataloged,
        id: ids.DD,
        initials: "DD",
        name: "Delta",
        type: "ss",
      }),
      createTestMachine({
        id: ids.EE,
        initials: "EE",
        name: "Epsilon",
        presenceStatus: "removed",
      }),
    ]);

    const [room] = await db
      .insert(tagTypes)
      .values({ name: "Room", slug: "room", exclusive: false })
      .returning();
    if (!room) throw new Error("insert failed");
    const tagRows = await db
      .insert(tags)
      .values([
        { name: "Front room", slug: "front-room", tagTypeId: room.id },
        { name: "Back room", slug: "back-room", tagTypeId: room.id },
        { name: "Restored", slug: "restored", tagTypeId: null },
        { name: "For sale", slug: "for-sale", tagTypeId: null },
        { name: "Empty", slug: "empty", tagTypeId: null },
      ])
      .returning({ id: tags.id, slug: tags.slug, typeId: tags.tagTypeId });
    const tagId = (slug: string): string => {
      const found = tagRows.find((row) => row.slug === slug);
      if (!found) throw new Error(`no tag ${slug}`);
      return found.id;
    };
    frontRoomId = tagId("front-room");
    const apply = (initials: keyof typeof ids, slug: string) => ({
      machineId: ids[initials],
      tagId: tagId(slug),
      tagTypeId: tagRows.find((row) => row.slug === slug)?.typeId ?? null,
    });
    await db
      .insert(machineTags)
      .values([
        apply("AA", "front-room"),
        apply("BB", "back-room"),
        apply("CC", "front-room"),
        apply("DD", "restored"),
        apply("EE", "for-sale"),
      ]);

    await db.insert(collections).values([
      { id: ownedCollectionId, name: "Mine", ownerId: viewerId },
      { id: sharedCollectionId, name: "Shared", ownerId: otherId },
      { id: privateCollectionId, name: "Private", ownerId: otherId },
    ]);
    await db.insert(collectionCollaborators).values({
      collectionId: sharedCollectionId,
      userId: viewerId,
      role: "editor",
    });
    await db.insert(collectionMachines).values([
      { collectionId: ownedCollectionId, machineId: ids.AA },
      { collectionId: sharedCollectionId, machineId: ids.BB },
      { collectionId: privateCollectionId, machineId: ids.CC },
    ]);

    await db
      .insert(issues)
      .values([
        createTestIssue("AA", { issueNumber: 1, title: "AA issue" }),
        createTestIssue("BB", { issueNumber: 1, title: "BB issue" }),
        createTestIssue("CC", { issueNumber: 1, title: "CC issue" }),
        createTestIssue("DD", { issueNumber: 1, title: "DD issue" }),
      ]);
  });

  async function matchedInitials(
    selection: { tag?: string[]; collection?: string[] },
    viewer: string | null = viewerId
  ): Promise<string[] | null> {
    const db = await getTestDb();
    const resolved = await resolveMachineGroupFilters(
      asDbOrTx(db),
      { tag: selection.tag ?? [], collection: selection.collection ?? [] },
      viewer
    );
    return resolved.machines?.map((machine) => machine.initials).sort() ?? null;
  }

  describe("Tag (12.2, 12.3)", () => {
    it("ORs tags within a tag type and ANDs across tag types", async () => {
      expect(
        await matchedInitials({
          tag: ["front-room", "back-room", "type:solid-state"],
        })
      ).toEqual(["AA", "BB"]);
    });

    it("treats tags with no tag type as one group", async () => {
      expect(await matchedInitials({ tag: ["restored", "for-sale"] })).toEqual([
        "DD",
        "EE",
      ]);
      expect(
        await matchedInitials({ tag: ["restored", "type:solid-state"] })
      ).toEqual(["DD"]);
    });

    it("matches automatic tags, such as a manufacturer", async () => {
      expect(await matchedInitials({ tag: ["manufacturer:stern"] })).toEqual([
        "AA",
      ]);
    });

    it("offers every tag grouped by tag type, empty hand-applied tags too", async () => {
      const db = await getTestDb();
      const { tag, machines: matched } = await resolveMachineGroupFilters(
        asDbOrTx(db),
        { tag: [], collection: [] },
        null
      );
      const groups = [...new Set(tag.options.map((o) => o.groupLabel))];
      expect(groups).toEqual(["Manufacturer", "Type", "Room", "Other tags"]);
      expect(tag.options.map((o) => o.value)).toContain("empty");
      expect(matched).toBeNull();
    });
  });

  describe("stale tag values (12.5)", () => {
    it("keeps a renamed tag selected, since its slug never changes", async () => {
      const db = await getTestDb();
      await db
        .update(tags)
        .set({ name: "Lobby" })
        .where(eq(tags.id, frontRoomId));
      const { tag } = await resolveMachineGroupFilters(
        asDbOrTx(db),
        { tag: ["front-room"], collection: [] },
        null
      );
      expect(tag.values).toEqual(["front-room"]);
    });

    it("replaces a merged tag with the tag it was merged into", async () => {
      const db = await getTestDb();
      await db
        .insert(tagSlugAliases)
        .values({ slug: "lobby", tagId: frontRoomId });
      const { tag, machines: matched } = await resolveMachineGroupFilters(
        asDbOrTx(db),
        { tag: ["lobby"], collection: [] },
        null
      );
      expect(tag.values).toEqual(["front-room"]);
      expect(matched?.map((m) => m.initials).sort()).toEqual(["AA", "CC"]);
    });

    it("drops a deleted tag and an automatic tag no machine carries", async () => {
      expect(
        await matchedInitials({ tag: ["gone", "manufacturer:bally"] })
      ).toBeNull();
    });
  });

  describe("Collection (12.4)", () => {
    it("offers the viewer's own and Editor Collections only, by name", async () => {
      const db = await getTestDb();
      const { collection } = await resolveMachineGroupFilters(
        asDbOrTx(db),
        { tag: [], collection: [] },
        viewerId
      );
      expect(collection.options.map((o) => o.name)).toEqual(["Mine", "Shared"]);
    });

    it("matches machines in any selected Collection", async () => {
      expect(
        await matchedInitials({
          collection: [ownedCollectionId, sharedCollectionId],
        })
      ).toEqual(["AA", "BB"]);
    });

    it("drops a Collection the viewer cannot open, revealing none of its machines", async () => {
      const db = await getTestDb();
      const { collection, machines: matched } =
        await resolveMachineGroupFilters(
          asDbOrTx(db),
          { tag: [], collection: [privateCollectionId] },
          viewerId
        );
      expect(collection.values).toEqual([]);
      expect(matched).toBeNull();
    });

    it("drops every Collection for an anonymous visitor", async () => {
      const db = await getTestDb();
      const { collection } = await resolveMachineGroupFilters(
        asDbOrTx(db),
        { tag: [], collection: [ownedCollectionId] },
        null
      );
      expect(collection.values).toEqual([]);
      expect(collection.options).toEqual([]);
    });

    it("ANDs the Collection filter with the Tag filter", async () => {
      expect(
        await matchedInitials({
          tag: ["front-room"],
          collection: [ownedCollectionId, sharedCollectionId],
        })
      ).toEqual(["AA"]);
    });
  });

  describe("Machines list", () => {
    it("narrows a Collection tab's scope and never widens it (collections-and-tags 4.4)", async () => {
      const db = await getTestDb();
      const result = await loadMachineViewFromDatabase(asDbOrTx(db), {
        scope: { kind: "collection", collectionId: sharedCollectionId },
        preset: "collection",
        // Front room alone would match AA and CC, neither in this scope.
        searchParams: new URLSearchParams(
          "presence=all&tag=front-room,back-room"
        ),
        viewerId,
      });
      expect(result.rows.map((row) => row.initials)).toEqual(["BB"]);
      expect(result.state.tag).toEqual(["back-room", "front-room"]);
      expect(result.scopeCount).toBe(1);
    });

    it("validates the URL's values and offers the viewer's options", async () => {
      const db = await getTestDb();
      const result = await loadMachineViewFromDatabase(asDbOrTx(db), {
        scope: { kind: "all" },
        preset: "machines",
        searchParams: new URLSearchParams(
          `presence=all&tag=lobby-gone,type:electromechanical&collection=${privateCollectionId}`
        ),
        viewerId,
      });
      expect(result.state.tag).toEqual(["type:electromechanical"]);
      expect(result.state.collection).toEqual([]);
      expect(result.rows.map((row) => row.initials)).toEqual(["CC"]);
      expect(result.collectionOptions.map((o) => o.id)).not.toContain(
        privateCollectionId
      );
    });
  });

  describe("Issues list (12.1: an issue matches when its machine does)", () => {
    async function issueTitles(query: string): Promise<string[]> {
      const db = await getTestDb();
      const { state, machineGroup } = await validateIssueViewState(
        asDbOrTx(db),
        parseIssueViewState(new URLSearchParams(query)),
        viewerId
      );
      const where = buildWhereConditions(
        issueFiltersFromState(state, viewerId, machineGroup),
        asDbOrTx(db)
      );
      const rows = await db.query.issues.findMany({ where: and(...where) });
      return rows.map((row) => row.title).sort();
    }

    it("matches issues on machines the Machine tag filter matches", async () => {
      expect(
        await issueTitles("presence=all&tag=front-room,type:solid-state")
      ).toEqual(["AA issue"]);
    });

    it("matches issues on machines in a Machine collection the viewer can open", async () => {
      expect(
        await issueTitles(`presence=all&collection=${sharedCollectionId}`)
      ).toEqual(["BB issue"]);
    });

    it("matches nothing when no machine holds the selected tags", async () => {
      expect(await issueTitles("presence=all&tag=empty")).toEqual([]);
    });

    it("ignores a Collection the viewer cannot open", async () => {
      expect(
        await issueTitles(`presence=all&collection=${privateCollectionId}`)
      ).toEqual(["AA issue", "BB issue", "CC issue", "DD issue"]);
    });
  });
});
