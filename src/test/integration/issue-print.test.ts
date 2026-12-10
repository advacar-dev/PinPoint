/**
 * Print issues (issues-list §9) against PGlite: the issues a print holds
 * (the list's own filters across every page, within its scope, narrowed by
 * the print filters), Machine tag and Machine collection print filters
 * resolved on the server (collections-and-tags 12.4, 12.5), which settings
 * Print options opens with, and saving them as print defaults.
 */
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTestDb, setupTestDb } from "~/test/setup/pglite";
import {
  createTestIssue,
  createTestMachine,
  createTestUser,
} from "~/test/helpers/factories";
import { signInAs, signOut } from "~/test/helpers/mock-auth";
import {
  collectionMachines,
  collections,
  issues,
  machines,
  machineTags,
  tags,
  userProfiles,
} from "~/server/db/schema";
import type { PrintSettings } from "~/lib/issues/print/settings";

// --- boundary mocks -------------------------------------------------------
vi.mock("~/lib/supabase/server", () => import("~/test/helpers/mock-auth"));
vi.mock("~/server/db", async () => {
  const { getTestDb } = await import("~/test/setup/pglite");
  return { db: await getTestDb() };
});

const { loadIssuePrint } = await import("~/lib/issues/print/load");
const { PRINT_DEFAULTS, PRINT_SETTINGS_PARAM } =
  await import("~/lib/issues/print/settings");
const { savePrintIssueDefaultsAction } =
  await import("~/app/(print)/issues/print/actions");

const VIEWER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const MINE = "33333333-3333-4333-8333-333333333333";
const THEIRS = "44444444-4444-4444-8444-444444444444";

const LIST = { name: "Issues", kind: null, path: "/issues" } as const;

function withFilters(filters: PrintSettings["filters"]): PrintSettings {
  return { ...PRINT_DEFAULTS, filters };
}

async function printed(
  query: string,
  options: { settings?: PrintSettings; scope?: string[] } = {}
): Promise<{ ids: string[]; settings: PrintSettings; saved: unknown }> {
  const searchParams = new URLSearchParams(query);
  if (options.settings !== undefined) {
    searchParams.set(PRINT_SETTINGS_PARAM, JSON.stringify(options.settings));
  }
  const data = await loadIssuePrint({
    searchParams: Object.fromEntries(searchParams),
    scope: options.scope,
    list: LIST,
  });
  return {
    ids: data.issues.map((issue) => issue.id).sort(),
    settings: data.settings,
    saved: data.saved,
  };
}

describe("loadIssuePrint — PGlite integration", () => {
  setupTestDb();

  /**
   * AA: Alpha, tagged Front room, 27 open issues (more than one page).
   * BB: Bravo, in the viewer's Collection; one open, one fixed.
   * CC: Charlie, in another person's private Collection; one open.
   */
  beforeEach(async () => {
    signInAs(VIEWER);
    const db = await getTestDb();
    await db
      .insert(userProfiles)
      .values([
        createTestUser({ id: VIEWER, firstName: "Vera", lastName: "Viewer" }),
        createTestUser({ id: OTHER, firstName: "Otto", lastName: "Other" }),
      ]);
    const uncataloged = { pinballmapExcluded: true } as const;
    await db
      .insert(machines)
      .values([
        createTestMachine({ ...uncataloged, initials: "AA", name: "Alpha" }),
        createTestMachine({ ...uncataloged, initials: "BB", name: "Bravo" }),
        createTestMachine({ ...uncataloged, initials: "CC", name: "Charlie" }),
      ]);
    const rows = await db
      .select({ id: machines.id, initials: machines.initials })
      .from(machines);
    const machineId = (initials: string): string => {
      const found = rows.find((row) => row.initials === initials);
      if (!found) throw new Error(`no machine ${initials}`);
      return found.id;
    };

    const [frontRoom] = await db
      .insert(tags)
      .values({ name: "Front room", slug: "front-room", tagTypeId: null })
      .returning({ id: tags.id });
    if (!frontRoom) throw new Error("insert failed");
    await db.insert(machineTags).values({
      machineId: machineId("AA"),
      tagId: frontRoom.id,
      tagTypeId: null,
    });

    await db.insert(collections).values([
      { id: MINE, name: "Mine", ownerId: VIEWER },
      { id: THEIRS, name: "Theirs", ownerId: OTHER },
    ]);
    await db.insert(collectionMachines).values([
      { collectionId: MINE, machineId: machineId("BB") },
      { collectionId: THEIRS, machineId: machineId("CC") },
    ]);

    await db.insert(issues).values([
      ...Array.from({ length: 27 }, (_, index) =>
        createTestIssue("AA", {
          issueNumber: index + 1,
          severity: index === 0 ? "major" : "minor",
        })
      ),
      createTestIssue("BB", { issueNumber: 1, severity: "major" }),
      createTestIssue("BB", { issueNumber: 2, status: "fixed" }),
      createTestIssue("CC", { issueNumber: 1, severity: "major" }),
    ]);
  });

  it("prints every issue the list matches, across all its pages (9.2)", async () => {
    const { ids } = await printed("");
    // 27 + BB-01 + CC-01; the list's default Status leaves out BB-02.
    expect(ids).toHaveLength(29);
    expect(ids).not.toContain("BB-02");
  });

  it("keeps the list's own filters and its tab's scope (9.2, 9.3)", async () => {
    expect((await printed("severity=major")).ids).toEqual([
      "AA-01",
      "BB-01",
      "CC-01",
    ]);
    expect(
      (await printed("severity=major", { scope: ["AA", "BB"] })).ids
    ).toEqual(["AA-01", "BB-01"]);
  });

  it("narrows by print filters and never widens the list (9.4)", async () => {
    expect(
      (await printed("", { settings: withFilters({ machine: ["BB"] }) })).ids
    ).toEqual(["BB-01"]);
    // The list leaves out fixed issues; a print filter cannot bring them back.
    expect(
      (await printed("", { settings: withFilters({ status: ["fixed"] }) })).ids
    ).toEqual([]);
    // Added but empty, a print filter narrows nothing.
    expect(
      (await printed("", { settings: withFilters({ severity: [] }) })).ids
    ).toHaveLength(29);
  });

  it("narrows by a Machine tag print filter and drops tags that do not exist", async () => {
    const tagged = await printed("severity=major", {
      settings: withFilters({ tag: ["front-room"] }),
    });
    expect(tagged.ids).toEqual(["AA-01"]);

    const missing = await printed("severity=major", {
      settings: withFilters({ tag: ["no-such-tag"] }),
    });
    expect(missing.settings.filters.tag).toEqual([]);
    expect(missing.ids).toEqual(["AA-01", "BB-01", "CC-01"]);
  });

  it("narrows by the viewer's own Collection and drops one they cannot open", async () => {
    const mine = await printed("", {
      settings: withFilters({ collection: [MINE] }),
    });
    expect(mine.ids).toEqual(["BB-01"]);

    const theirs = await printed("severity=major", {
      settings: withFilters({ collection: [THEIRS] }),
    });
    expect(theirs.settings.filters.collection).toEqual([]);
    expect(theirs.ids).toEqual(["AA-01", "BB-01", "CC-01"]);
  });

  it("ANDs a list's Machine tag with a print filter's Machine collection", async () => {
    const { ids } = await printed("tag=front-room", {
      settings: withFilters({ collection: [MINE] }),
    });
    expect(ids).toEqual([]);
  });

  describe("settings Print options opens with (9.15, 9.16)", () => {
    const saved: PrintSettings = {
      ...PRINT_DEFAULTS,
      groupBy: "severity",
      notes: false,
    };

    async function storeDefaults(value: unknown): Promise<void> {
      const db = await getTestDb();
      await db
        .update(userProfiles)
        .set({ printIssueDefaults: value })
        .where(eq(userProfiles.id, VIEWER));
    }

    it("opens with the built-in defaults when the person has none", async () => {
      const result = await printed("");
      expect(result.saved).toBeNull();
      expect(result.settings).toEqual(PRINT_DEFAULTS);
    });

    it("opens with the person's print defaults", async () => {
      await storeDefaults(saved);
      const result = await printed("");
      expect(result.saved).toEqual(saved);
      expect(result.settings).toEqual(saved);
    });

    it("prefers settings in the URL over print defaults", async () => {
      await storeDefaults(saved);
      const fromUrl = { ...PRINT_DEFAULTS, groupBy: null };
      expect((await printed("", { settings: fromUrl })).settings).toEqual(
        fromUrl
      );
    });

    it("ignores stored defaults that are no longer valid", async () => {
      await storeDefaults({ groupBy: "colour" });
      const result = await printed("");
      expect(result.saved).toBeNull();
      expect(result.settings).toEqual(PRINT_DEFAULTS);
    });

    it("opens with the built-in defaults for someone signed out", async () => {
      signOut();
      const result = await printed("");
      expect(result.saved).toBeNull();
      expect(result.settings).toEqual(PRINT_DEFAULTS);
    });
  });
});

describe("savePrintIssueDefaultsAction — PGlite integration", () => {
  setupTestDb();

  beforeEach(async () => {
    const db = await getTestDb();
    await db
      .insert(userProfiles)
      .values(
        createTestUser({ id: VIEWER, firstName: "Vera", lastName: "Viewer" })
      );
  });

  async function storedDefaults(): Promise<unknown> {
    const db = await getTestDb();
    const [row] = await db
      .select({ value: userProfiles.printIssueDefaults })
      .from(userProfiles)
      .where(eq(userProfiles.id, VIEWER));
    return row?.value ?? null;
  }

  it("saves the settings as the person's own print defaults (9.16)", async () => {
    signInAs(VIEWER);
    const settings: PrintSettings = {
      ...PRINT_DEFAULTS,
      groupBy: "status",
      filters: { severity: ["major"], tag: ["front-room"] },
    };
    const result = await savePrintIssueDefaultsAction(settings);
    expect(result.ok).toBe(true);
    expect(await storedDefaults()).toEqual(settings);
  });

  it("refuses someone signed out and stores nothing", async () => {
    signOut();
    const result = await savePrintIssueDefaultsAction(PRINT_DEFAULTS);
    expect(result.ok).toBe(false);
    expect(await storedDefaults()).toBeNull();
  });

  it("refuses settings that are not valid", async () => {
    signInAs(VIEWER);
    // Machine initials are capitals and digits.
    const invalid = withFilters({ machine: ["not initials"] });
    const result = await savePrintIssueDefaultsAction(invalid);
    expect(result.ok).toBe(false);
    expect(await storedDefaults()).toBeNull();
  });
});
