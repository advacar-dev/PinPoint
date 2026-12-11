import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  asDbOrTx,
  countDbQueries,
  getTestDb,
  setupTestDb,
} from "~/test/setup/pglite";
import { createTestMachine } from "~/test/helpers/factories";
import {
  expectTagsMatchCatalog,
  loadMachineTagSource,
  tagsOfMachine,
} from "~/test/helpers/machine-tags";
import { machines, opdbMachines, pinballmapCatalog } from "~/server/db/schema";
import type { MachineTag } from "~/lib/tags/types";

vi.mock("~/server/db", async () => {
  const { getTestDb } = await import("~/test/setup/pglite");
  return { db: await getTestDb() };
});

const { loadMachineViewFromDatabase } =
  await import("~/lib/machines/view/queries");
const { listTags } = await import("~/lib/tags/tags");

/**
 * Type, Display and Player Count tags (spec collections-and-tags 9.1–9.6): taken
 * from the stored OPDB record of a machine's catalog title, or from the
 * hand-entered model of an uncataloged machine (PP-wqit.14) — never from a
 * machine with neither.
 */
describe("OPDB tags", () => {
  setupTestDb();

  beforeEach(async () => {
    const db = await getTestDb();
    await db.insert(opdbMachines).values([
      {
        opdbId: "G5Dz7-Mq139",
        name: "Funhouse",
        type: "ss",
        display: "alphanumeric",
        playerCount: 4,
      },
      {
        opdbId: "G4xlK-MDEKL",
        name: "Free Fall",
        type: "em",
        display: "reels",
        playerCount: 1,
      },
      // Machine-level record an alias falls back to.
      {
        opdbId: "GweeP-Ml9pZ",
        name: "Godzilla (Premium)",
        type: "ss",
        display: "lcd",
        playerCount: 4,
      },
      // A record OPDB left blank produces no tags.
      { opdbId: "GblNk-Mblnk", name: "Blank" },
    ]);
    await db.insert(pinballmapCatalog).values([
      { pinballmapMachineId: 1, name: "Funhouse", opdbId: "G5Dz7-Mq139" },
      { pinballmapMachineId: 2, name: "Free Fall", opdbId: "G4xlK-MDEKL" },
      {
        pinballmapMachineId: 3,
        name: "Godzilla (Premium)",
        opdbId: "GweeP-Ml9pZ-ARZoY",
      },
      { pinballmapMachineId: 4, name: "Blank", opdbId: "GblNk-Mblnk" },
      { pinballmapMachineId: 5, name: "No OPDB", opdbId: null },
    ]);
    await db.insert(machines).values([
      createTestMachine({
        initials: "FH",
        name: "Funhouse",
        pinballmapMachineId: 1,
      }),
      createTestMachine({
        initials: "FF",
        name: "Free Fall",
        pinballmapMachineId: 2,
        presenceStatus: "removed",
      }),
      createTestMachine({
        initials: "GZ",
        name: "Godzilla",
        pinballmapMachineId: 3,
      }),
      createTestMachine({
        initials: "BLK",
        name: "Blank",
        pinballmapMachineId: 4,
      }),
      createTestMachine({
        initials: "NOP",
        name: "No OPDB",
        pinballmapMachineId: 5,
      }),
      // An uncataloged machine with a blank manual model has no such tags.
      createTestMachine({
        initials: "HB",
        name: "Homebrew",
        pinballmapExcluded: true,
        manufacturer: "Garage",
      }),
      // An uncataloged machine's hand-entered values tag it like OPDB's do.
      createTestMachine({
        initials: "KS",
        name: "Kordek Special",
        pinballmapExcluded: true,
        type: "em",
        display: "lights",
        playerCount: 2,
      }),
    ]);
  });

  it("groups machines into ordered, labeled tags of each type", async () => {
    const groups = await listTags(asDbOrTx(await getTestDb()));
    const summary = (type: "type" | "display" | "player-count") =>
      (
        groups.find(
          (group) => group.kind === "automatic" && group.type.id === type
        )?.tags ?? []
      ).map((tag) => ({
        slug: tag.slug,
        name: tag.name,
        initials: tag.machines.map((machine) => machine.initials),
      }));

    expect(summary("type")).toEqual([
      {
        slug: "electromechanical",
        name: "Electromechanical",
        initials: ["FF", "KS"],
      },
      { slug: "solid-state", name: "Solid State", initials: ["FH", "GZ"] },
    ]);
    expect(summary("display")).toEqual([
      { slug: "reels", name: "Reels", initials: ["FF"] },
      { slug: "lights", name: "Lights", initials: ["KS"] },
      { slug: "alphanumeric", name: "Alphanumeric", initials: ["FH"] },
      { slug: "lcd", name: "LCD", initials: ["GZ"] },
    ]);
    expect(summary("player-count")).toEqual([
      { slug: "1-player", name: "1 Player", initials: ["FF"] },
      { slug: "2-players", name: "2 Players", initials: ["KS"] },
      { slug: "4-players", name: "4 Players", initials: ["FH", "GZ"] },
    ]);
  });

  it("lists a machine's tags in tag type order, and none without OPDB data", async () => {
    const db = await getTestDb();
    const idOf = async (initials: string): Promise<string> =>
      (
        await db.query.machines.findFirst({
          where: (machine, { eq }) => eq(machine.initials, initials),
          columns: { id: true },
        })
      )?.id ?? "";

    const gz = await tagsOfMachine(asDbOrTx(db), await idOf("GZ"));
    const label = (tag: MachineTag): string =>
      `${tag.kind === "automatic" ? tag.type : "hand"}:${tag.name}`;
    expect(gz.map(label)).toEqual([
      "type:Solid State",
      "display:LCD",
      "player-count:4 Players",
    ]);
    for (const initials of ["BLK", "NOP"]) {
      expect(await tagsOfMachine(asDbOrTx(db), await idOf(initials))).toEqual(
        []
      );
    }
    expect(
      (await tagsOfMachine(asDbOrTx(db), await idOf("HB"))).map(label)
    ).toEqual(["manufacturer:Garage"]);
    expect(
      (await tagsOfMachine(asDbOrTx(db), await idOf("KS"))).map(label)
    ).toEqual([
      "type:Electromechanical",
      "display:Lights",
      "player-count:2 Players",
    ]);
  });

  it("gives every machine the tags the whole-catalog browse gives it", async () => {
    await expectTagsMatchCatalog(asDbOrTx(await getTestDb()));
  });

  it("reads a machine's tags with three queries, however many machines exist", async () => {
    const db = await getTestDb();
    const gz = await db.query.machines.findFirst({
      where: (machine, { eq }) => eq(machine.initials, "GZ"),
      columns: { id: true },
    });
    const source = await loadMachineTagSource(asDbOrTx(db), gz?.id ?? "");
    const { getTagsForMachine } = await import("~/lib/tags/tags");

    // Its hand-applied tags, every machine's manufacturer, and its OPDB record.
    const { result, queries } = await countDbQueries(() =>
      getTagsForMachine(asDbOrTx(db), source)
    );

    expect(queries).toBe(3);
    expect(result.length).toBeGreaterThan(0);
  });

  it("scopes Machine View to a tag's members", async () => {
    const result = await loadMachineViewFromDatabase(
      asDbOrTx(await getTestDb()),
      {
        scope: { kind: "tag", tagType: "player-count", slug: "4-players" },
        preset: "collection",
        viewerId: null,
        searchParams: new URLSearchParams({ columns: "machine" }),
      }
    );
    expect(result.rows.map((row) => row.initials).sort()).toEqual(["FH", "GZ"]);
  });
});

/**
 * The tag catalog reads machines, their catalog title and the OPDB record in
 * one query (PP-90to2.3). The OPDB record is the title's own row when the copy
 * holds it, else the machine-level row an alias belongs to.
 */
describe("tag catalog OPDB lookup", () => {
  setupTestDb();

  beforeEach(async () => {
    const db = await getTestDb();
    await db.insert(opdbMachines).values([
      {
        opdbId: "GaaaA-Mbase",
        name: "Base",
        type: "em",
        display: "reels",
        playerCount: 1,
      },
      // An alias the copy does hold: its own values win over the machine's.
      {
        opdbId: "GaaaA-Mbase-Aedit",
        name: "Base (Edition)",
        type: "ss",
        display: "dmd",
        playerCount: 3,
      },
      {
        opdbId: "GbbbB-Mplain",
        name: "Plain",
        type: "ss",
        display: "lcd",
        playerCount: 2,
      },
    ]);
    await db.insert(pinballmapCatalog).values([
      { pinballmapMachineId: 1, name: "Base", opdbId: "GaaaA-Mbase" },
      {
        pinballmapMachineId: 2,
        name: "Base (Edition)",
        opdbId: "GaaaA-Mbase-Aedit",
      },
      // An alias the copy lacks: falls back to the machine-level record.
      {
        pinballmapMachineId: 3,
        name: "Base (Other)",
        opdbId: "GaaaA-Mbase-Amissing",
      },
      { pinballmapMachineId: 4, name: "Plain", opdbId: "GbbbB-Mplain" },
      // An OPDB id the copy holds no record for, alias or machine-level.
      {
        pinballmapMachineId: 5,
        name: "Unknown",
        opdbId: "GzzzZ-Mnone-Aalias",
      },
    ]);
    await db.insert(machines).values([
      createTestMachine({
        initials: "BS",
        name: "Base",
        pinballmapMachineId: 1,
      }),
      createTestMachine({
        initials: "ED",
        name: "Edition",
        pinballmapMachineId: 2,
      }),
      createTestMachine({
        initials: "OT",
        name: "Other",
        pinballmapMachineId: 3,
      }),
      createTestMachine({
        initials: "PL",
        name: "Plain",
        pinballmapMachineId: 4,
        presenceStatus: "removed",
      }),
      createTestMachine({
        initials: "UK",
        name: "Unknown",
        pinballmapMachineId: 5,
      }),
    ]);
  });

  it("tags each machine from its own record, else its machine-level one", async () => {
    const groups = await listTags(asDbOrTx(await getTestDb()));
    const initialsByTag = (type: string): Record<string, string[]> =>
      Object.fromEntries(
        (
          groups.find(
            (group) => group.kind === "automatic" && group.type.id === type
          )?.tags ?? []
        ).map((tag) => [
          tag.slug,
          tag.machines.map((machine) => machine.initials),
        ])
      );

    expect(initialsByTag("type")).toEqual({
      electromechanical: ["BS", "OT"],
      "solid-state": ["ED", "PL"],
    });
    expect(initialsByTag("display")).toEqual({
      reels: ["BS", "OT"],
      dmd: ["ED"],
      lcd: ["PL"],
    });
    expect(initialsByTag("player-count")).toEqual({
      "1-player": ["BS", "OT"],
      "3-players": ["ED"],
      "2-players": ["PL"],
    });
  });

  it("gives every machine the tags the per-machine path gives it", async () => {
    // That path reads its OPDB record through `getOpdbRecords`, so any drift
    // between the catalog's SQL and `machineLevelOpdbId` shows here.
    await expectTagsMatchCatalog(asDbOrTx(await getTestDb()));
  });

  it("loads the catalog's automatic tags in one query", async () => {
    const db = asDbOrTx(await getTestDb());
    const { queries } = await countDbQueries(() => listTags(db));

    // One automatic-tag read plus the hand tag types, tags and applications.
    // The two groups load together, so they share one round trip.
    expect(queries).toBe(4);
  });
});
