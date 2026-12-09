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
