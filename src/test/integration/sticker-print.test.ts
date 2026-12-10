/**
 * Print stickers' defaults (coin-door-stickers §4.11, §4.15) against
 * PGlite: which Options the page opens with, and saving them.
 */
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTestDb, setupTestDb } from "~/test/setup/pglite";
import { createTestMachine, createTestUser } from "~/test/helpers/factories";
import { signInAs, signOut } from "~/test/helpers/mock-auth";
import { machines, userProfiles } from "~/server/db/schema";

// --- boundary mocks -------------------------------------------------------
vi.mock("~/lib/supabase/server", () => import("~/test/helpers/mock-auth"));
vi.mock("~/server/db", async () => {
  const { getTestDb } = await import("~/test/setup/pglite");
  return { db: await getTestDb() };
});

const { loadStickerPrint } = await import("~/lib/machines/stickers/load");
const { savePrintStickerDefaultsAction } =
  await import("~/app/(print)/m/stickers/print/actions");

const VIEWER = "11111111-1111-4111-8111-111111111111";

describe("Print stickers' defaults — PGlite integration", () => {
  setupTestDb();

  beforeEach(async () => {
    signInAs(VIEWER);
    const db = await getTestDb();
    await db
      .insert(userProfiles)
      .values(
        createTestUser({ id: VIEWER, firstName: "Vera", lastName: "Viewer" })
      );
    await db.insert(machines).values(
      createTestMachine({
        pinballmapExcluded: true,
        initials: "AA",
        name: "Alpha",
      })
    );
  });

  async function storeDefaults(value: unknown): Promise<void> {
    const db = await getTestDb();
    await db
      .update(userProfiles)
      .set({ printStickerDefaults: value })
      .where(eq(userProfiles.id, VIEWER));
  }

  async function storedDefaults(): Promise<unknown> {
    const db = await getTestDb();
    const [row] = await db
      .select({ value: userProfiles.printStickerDefaults })
      .from(userProfiles)
      .where(eq(userProfiles.id, VIEWER));
    return row?.value ?? null;
  }

  async function opened(
    query: string
  ): Promise<{ spares: boolean; showOwner: boolean; saved: unknown }> {
    const data = await loadStickerPrint(
      Object.fromEntries(new URLSearchParams(query))
    );
    return {
      spares: data.spares,
      showOwner: data.showOwner,
      saved: data.saved,
    };
  }

  it("4.11: opens with both Options on when the person has no defaults", async () => {
    expect(await opened("")).toEqual({
      spares: true,
      showOwner: true,
      saved: null,
    });
  });

  it("4.15: opens with the person's saved Options, and the address sets one apart", async () => {
    await storeDefaults({ spares: false, showOwner: false });
    expect(await opened("")).toEqual({
      spares: false,
      showOwner: false,
      saved: { spares: false, showOwner: false },
    });
    expect((await opened("spares=on")).spares).toBe(true);
  });

  it("reads a stored value of an old or bad shape leniently", async () => {
    await storeDefaults({ spares: false });
    expect((await opened("")).saved).toEqual({
      spares: false,
      showOwner: true,
    });
    await storeDefaults("both");
    expect((await opened("")).saved).toBeNull();
  });

  async function addMarsMachines(): Promise<void> {
    const db = await getTestDb();
    await db.insert(machines).values([
      createTestMachine({
        initials: "ZM",
        name: "Mars Zulu",
        ownerId: VIEWER,
      }),
      createTestMachine({ initials: "MA", name: "Mars Alpha" }),
      createTestMachine({ initials: "MM", name: "Mars Mid" }),
    ]);
  }

  it("4.7: lists no From machines without a From filter", async () => {
    await addMarsMachines();
    // The list's default presence is itself a filter, so "none" needs `all`.
    const data = await loadStickerPrint({ presence: "all" });
    expect(data.fromMachines).toEqual([]);
    expect(data.machines.length).toBe(4);
  });

  it("4.7: lists From machines in title order, with no owner as null", async () => {
    await addMarsMachines();
    const data = await loadStickerPrint({ q: "mars" });
    expect(data.fromMachines).toEqual([
      {
        initials: "MA",
        name: "Mars Alpha",
        ownerName: null,
        ownedByOrganization: false,
      },
      {
        initials: "MM",
        name: "Mars Mid",
        ownerName: null,
        ownedByOrganization: false,
      },
      {
        initials: "ZM",
        name: "Mars Zulu",
        ownerName: "Vera Viewer",
        ownedByOrganization: false,
      },
    ]);
    expect(data.organizationName).toBeNull();
  });

  it("2.7: marks the Organization account's machines and names it", async () => {
    await addMarsMachines();
    const db = await getTestDb();
    await db
      .update(userProfiles)
      .set({ isOrganizationAccount: true })
      .where(eq(userProfiles.id, VIEWER));
    const data = await loadStickerPrint({ q: "mars" });
    expect(data.organizationName).toBe("Vera Viewer");
    expect(
      data.fromMachines.map((machine) => [
        machine.initials,
        machine.ownedByOrganization,
      ])
    ).toEqual([
      ["MA", false],
      ["MM", false],
      ["ZM", true],
    ]);
  });

  it("4.6: prunes unchecked and owner-line-unchecked initials to machines present", async () => {
    await addMarsMachines();
    const data = await loadStickerPrint({
      q: "mars",
      skip: "MA,AA,NOPE",
      noOwner: "ZM,AA,NOPE",
      add: "AA",
      noOwnerAdd: "AA,MM",
    });
    // AA exists but is not a From match; NOPE does not exist.
    expect(data.unchecked).toEqual(["MA"]);
    expect(data.noOwnerFrom).toEqual(["ZM"]);
    // Added-by-hand owner-line entries are kept only for added machines.
    expect(data.noOwnerAdded).toEqual(["AA"]);
  });

  it("4.9: drops Added by hand initials that match no machine", async () => {
    const data = await loadStickerPrint({ add: "ZZ,AA,GONE" });
    expect(data.added).toEqual(["AA"]);
  });

  it("4.15: saves only the Options as the person's defaults", async () => {
    const options = { spares: false, showOwner: true, added: ["AA"] };
    const result = await savePrintStickerDefaultsAction(options);
    expect(result.ok).toBe(true);
    expect(await storedDefaults()).toEqual({ spares: false, showOwner: true });
  });

  it("4.15: refuses someone signed out, who opens with §4.11's Options", async () => {
    await storeDefaults({ spares: false, showOwner: false });
    signOut();
    const result = await savePrintStickerDefaultsAction({
      spares: true,
      showOwner: true,
    });
    expect(result.ok).toBe(false);
    expect(await opened("")).toEqual({
      spares: true,
      showOwner: true,
      saved: null,
    });
  });
});
