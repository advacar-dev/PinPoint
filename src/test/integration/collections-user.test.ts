import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  asDbOrTx,
  captureDbSql,
  getTestDb,
  setupTestDb,
} from "~/test/setup/pglite";
import { createTestMachine, createTestUser } from "~/test/helpers/factories";
import {
  collections,
  collectionMachines,
  machines,
  userProfiles,
} from "~/server/db/schema";
import {
  getCollection,
  getCollectionByViewToken,
  getCollectionPickerMachines,
  getCollectionViewToken,
} from "~/lib/collections/user";

describe("getCollection", () => {
  setupTestDb();

  async function seed() {
    const db = await getTestDb();
    const owner = createTestUser({ firstName: "Cara", lastName: "Curator" });
    const other = createTestUser({ firstName: "Dan", lastName: "Other" });
    await db.insert(userProfiles).values([owner, other]);

    // Machines span two owners — a collection may include machines the
    // curator does not own.
    const zeta = createTestMachine({
      initials: "ZZ",
      name: "Zeta",
      ownerId: owner.id,
    });
    const alpha = createTestMachine({
      initials: "AA",
      name: "Alpha",
      ownerId: other.id,
    });
    const excluded = createTestMachine({
      initials: "XX",
      name: "Excluded",
      ownerId: owner.id,
    });
    await db.insert(machines).values([zeta, alpha, excluded]);

    const [collection] = await db
      .insert(collections)
      .values({ name: "Summer Classic", ownerId: owner.id })
      .returning();
    await db.insert(collectionMachines).values([
      { collectionId: collection.id, machineId: zeta.id },
      { collectionId: collection.id, machineId: alpha.id },
    ]);
    return { db, owner, collection, zeta, alpha };
  }

  it("returns minimal identities for members across owners, sorted by name", async () => {
    const { owner, collection, zeta } = await seed();
    const db = await getTestDb();
    const result = await getCollection(asDbOrTx(db), collection.id);
    expect(result).not.toBeNull();
    expect(result?.name).toBe("Summer Classic");
    expect(result?.owner).toEqual({ id: owner.id, name: "Cara Curator" });
    expect(result?.machines.map((m) => m.initials)).toEqual(["AA", "ZZ"]);
    expect(result?.machines[1]).toEqual({
      id: zeta.id,
      initials: "ZZ",
      name: "Zeta",
      presenceStatus: "on_the_floor",
    });
  });

  it("excludes non-member machines", async () => {
    const { collection } = await seed();
    const db = await getTestDb();
    const result = await getCollection(asDbOrTx(db), collection.id);
    expect(result?.machines.map((m) => m.initials)).not.toContain("XX");
  });

  it("returns an empty machine list for a collection with no members", async () => {
    const db = await getTestDb();
    const owner = createTestUser();
    await db.insert(userProfiles).values(owner);
    const [collection] = await db
      .insert(collections)
      .values({ name: "Empty", ownerId: owner.id })
      .returning();
    const result = await getCollection(asDbOrTx(db), collection.id);
    expect(result?.machines).toEqual([]);
  });

  it("reads the collection, owner, and machines in one query, Removed members included", async () => {
    const { owner, collection, db } = await seed();
    const removed = createTestMachine({
      initials: "RM",
      name: "Mothballed",
      presenceStatus: "removed",
    });
    await db.insert(machines).values(removed);
    await db
      .insert(collectionMachines)
      .values({ collectionId: collection.id, machineId: removed.id });

    const { result, sql: executedQueries } = await captureDbSql(() =>
      getCollection(asDbOrTx(db), collection.id)
    );
    expect(executedQueries).toHaveLength(1);
    expect(result?.owner).toEqual({ id: owner.id, name: "Cara Curator" });
    // Name order, with the Removed member kept (it is still the collection's).
    expect(result?.machines.map((m) => [m.initials, m.presenceStatus])).toEqual(
      [
        ["AA", "on_the_floor"],
        ["RM", "removed"],
        ["ZZ", "on_the_floor"],
      ]
    );
  });

  it("reads an empty collection and its owner in one query", async () => {
    const db = await getTestDb();
    const owner = createTestUser({ firstName: "Eve", lastName: "Empty" });
    await db.insert(userProfiles).values(owner);
    const [collection] = await db
      .insert(collections)
      .values({ name: "Empty", ownerId: owner.id })
      .returning();
    const { result, sql: executedQueries } = await captureDbSql(() =>
      getCollection(asDbOrTx(db), collection.id)
    );
    expect(executedQueries).toHaveLength(1);
    expect(result).toMatchObject({
      id: collection.id,
      owner: { id: owner.id, name: "Eve Empty" },
      machines: [],
    });
  });

  it("returns null for unknown or malformed ids", async () => {
    const db = await getTestDb();
    expect(await getCollection(asDbOrTx(db), randomUUID())).toBeNull();
    expect(await getCollection(asDbOrTx(db), "not-a-uuid")).toBeNull();
  });

  it("never selects or returns view_token", async () => {
    const db = await getTestDb();
    const owner = createTestUser();
    await db.insert(userProfiles).values(owner);
    const [collection] = await db
      .insert(collections)
      .values({ name: "Shared", ownerId: owner.id, viewToken: "tok_secret99" })
      .returning();

    const { result, sql: executedQueries } = await captureDbSql(() =>
      getCollection(asDbOrTx(db), collection.id)
    );
    expect(result).not.toBeNull();
    expect("viewToken" in (result ?? {})).toBe(false);
    expect(executedQueries.join("\n")).not.toMatch(/view_token/i);
  });
});

describe("getCollectionViewToken", () => {
  setupTestDb();

  it("returns the token when sharing is on, and null when off or unknown", async () => {
    const db = await getTestDb();
    const owner = createTestUser();
    await db.insert(userProfiles).values(owner);
    const [shared] = await db
      .insert(collections)
      .values({ name: "Shared", ownerId: owner.id, viewToken: "tok_owner123" })
      .returning();
    const [unshared] = await db
      .insert(collections)
      .values({ name: "Private", ownerId: owner.id })
      .returning();

    expect(await getCollectionViewToken(asDbOrTx(db), shared.id)).toBe(
      "tok_owner123"
    );
    expect(await getCollectionViewToken(asDbOrTx(db), unshared.id)).toBeNull();
    expect(await getCollectionViewToken(asDbOrTx(db), randomUUID())).toBeNull();
    expect(await getCollectionViewToken(asDbOrTx(db), "not-a-uuid")).toBeNull();
  });
});

describe("getCollectionByViewToken", () => {
  setupTestDb();

  it("resolves a collection by its view token (same shape as getCollection)", async () => {
    const db = await getTestDb();
    const owner = createTestUser({ firstName: "Cara", lastName: "Curator" });
    await db.insert(userProfiles).values(owner);
    const zeta = createTestMachine({ initials: "ZZ", name: "Zeta" });
    await db.insert(machines).values(zeta);
    const [collection] = await db
      .insert(collections)
      .values({ name: "Shared", ownerId: owner.id, viewToken: "tok_abc123" })
      .returning();
    await db
      .insert(collectionMachines)
      .values({ collectionId: collection.id, machineId: zeta.id });

    const result = await getCollectionByViewToken(asDbOrTx(db), "tok_abc123");
    expect(result?.id).toBe(collection.id);
    expect(result?.name).toBe("Shared");
    expect("viewToken" in (result ?? {})).toBe(false);
    expect(result?.machines.map((m) => m.initials)).toEqual(["ZZ"]);
  });

  it("reads the collection, owner, and machines in one query", async () => {
    const db = await getTestDb();
    const owner = createTestUser({ firstName: "Cara", lastName: "Curator" });
    await db.insert(userProfiles).values(owner);
    const machineRows = [
      createTestMachine({ initials: "ZZ", name: "Zeta" }),
      createTestMachine({ initials: "AA", name: "Alpha" }),
    ];
    await db.insert(machines).values(machineRows);
    const [collection] = await db
      .insert(collections)
      .values({ name: "Shared", ownerId: owner.id, viewToken: "tok_oneq" })
      .returning();
    await db.insert(collectionMachines).values(
      machineRows.map((machine) => ({
        collectionId: collection.id,
        machineId: machine.id,
      }))
    );

    const { result, sql: executedQueries } = await captureDbSql(() =>
      getCollectionByViewToken(asDbOrTx(db), "tok_oneq")
    );
    expect(executedQueries).toHaveLength(1);
    expect(result?.owner).toEqual({ id: owner.id, name: "Cara Curator" });
    expect(result?.machines.map((m) => m.initials)).toEqual(["AA", "ZZ"]);
  });

  it("returns null for an unknown token", async () => {
    const db = await getTestDb();
    expect(
      await getCollectionByViewToken(asDbOrTx(db), "nope-not-a-token")
    ).toBeNull();
  });

  it("returns null for an empty token (never matches a NULL column)", async () => {
    const db = await getTestDb();
    const owner = createTestUser();
    await db.insert(userProfiles).values(owner);
    // A collection with sharing OFF (viewToken NULL) must be unreachable.
    await db
      .insert(collections)
      .values({ name: "Private", ownerId: owner.id })
      .returning();
    expect(await getCollectionByViewToken(asDbOrTx(db), "")).toBeNull();
  });
});

describe("getCollectionPickerMachines", () => {
  setupTestDb();

  it("leaves out Removed machines except the collection's own, alphabetical", async () => {
    const db = await getTestDb();
    const owner = createTestUser();
    await db.insert(userProfiles).values(owner);
    const floor = createTestMachine({ initials: "FL", name: "Floor" });
    const kept = createTestMachine({
      initials: "KP",
      name: "Kept",
      presenceStatus: "removed",
    });
    const sold = createTestMachine({
      initials: "SD",
      name: "Sold",
      presenceStatus: "removed",
    });
    const away = createTestMachine({
      initials: "AW",
      name: "Away",
      presenceStatus: "off_the_floor",
    });
    await db.insert(machines).values([floor, kept, sold, away]);
    const [collection] = await db
      .insert(collections)
      .values({ name: "Picks", ownerId: owner.id })
      .returning();
    if (!collection) throw new Error("seed failed");
    await db
      .insert(collectionMachines)
      .values({ collectionId: collection.id, machineId: kept.id });

    const forCollection = await getCollectionPickerMachines(
      asDbOrTx(db),
      collection.id
    );
    expect(forCollection.map((m) => m.initials)).toEqual(["AW", "FL", "KP"]);

    const forNewCollection = await getCollectionPickerMachines(
      asDbOrTx(db),
      null
    );
    expect(forNewCollection.map((m) => m.initials)).toEqual(["AW", "FL"]);
  });
});
