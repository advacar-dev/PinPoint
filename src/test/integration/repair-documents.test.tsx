import type React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { asDbOrTx, getTestDb, setupTestDb } from "~/test/setup/pglite";
import { seedMachine } from "~/test/helpers/seed";
import { pinballmapCatalog, repairDocuments } from "~/server/db/schema";
import type * as RateLimit from "~/lib/rate-limit";
import type { RepairDocumentRow } from "~/lib/repair-documents/types";

vi.mock("~/lib/repair-documents/kineticist", () => ({
  fetchRepairDocuments: vi.fn(),
  fetchDocumentLink: vi.fn(),
}));
vi.mock("~/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof RateLimit>()),
  checkDocumentOpenLimit: vi.fn(),
}));
const requestHeaders = vi.hoisted(() => ({ current: new Headers() }));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(requestHeaders.current),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));

import {
  fetchDocumentLink,
  fetchRepairDocuments,
} from "~/lib/repair-documents/kineticist";
import { checkDocumentOpenLimit } from "~/lib/rate-limit";

const { getRepairDocuments, refreshRepairDocuments } =
  await import("~/lib/repair-documents/records");
const { default: RepairDocumentPage } =
  await import("~/app/(app)/m/[initials]/documents/[fileId]/page");

const PRO = "GweeP-MW95j";
const PREMIUM = "GweeP-Ml9pZ-ARZoY";

const row = (
  opdbId: string,
  fileId: string,
  over: Partial<RepairDocumentRow> = {}
): RepairDocumentRow => ({
  opdbId,
  fileId,
  name: fileId,
  kind: "manual",
  format: "pdf",
  sizeBytes: 1000,
  ...over,
});

/** The stored list of repair documents (spec repair-documents §2 and §4). */
describe("repair documents", () => {
  setupTestDb();

  beforeEach(async () => {
    vi.clearAllMocks();
    const db = await getTestDb();
    await db.insert(pinballmapCatalog).values([
      { pinballmapMachineId: 1, name: "Godzilla (Pro)", opdbId: PRO },
      { pinballmapMachineId: 2, name: "Godzilla (Premium)", opdbId: PREMIUM },
      { pinballmapMachineId: 3, name: "Homebrew", opdbId: null },
    ]);
    await seedMachine({ initials: "PRO", pinballmapMachineId: 1 });
    await seedMachine({ initials: "PREM", pinballmapMachineId: 2 });
    await seedMachine({ initials: "HOME", pinballmapMachineId: 3 });
  });

  async function refresh(...rows: RepairDocumentRow[]): Promise<number> {
    vi.mocked(fetchRepairDocuments).mockResolvedValue(rows);
    return refreshRepairDocuments(asDbOrTx(await getTestDb()), "key");
  }
  async function names(initials: string): Promise<string[]> {
    const tx = asDbOrTx(await getTestDb());
    return (await getRepairDocuments(tx, initials)).map((d) => d.name);
  }

  it("asks for each game once, and drops documents Kineticist removed (spec 2.3)", async () => {
    await refresh(row(PRO, "old"), row(PRO, "kept"));
    expect(vi.mocked(fetchRepairDocuments).mock.calls[0]?.[1]).toHaveLength(1);
    expect(await refresh(row(PRO, "kept"))).toBe(1);
    expect(await names("PRO")).toEqual(["kept"]);
  });

  it.each([
    ["fails", (): Promise<never> => Promise.reject(new Error("down")), "down"],
    [
      "finds nothing",
      (): Promise<RepairDocumentRow[]> => Promise.resolve([]),
      "keeping the stored list",
    ],
  ])(
    "keeps the stored list when a refresh %s (spec 2.4)",
    async (_n, fetchRows, message) => {
      await refresh(row(PRO, "kept"));
      vi.mocked(fetchRepairDocuments).mockImplementation(fetchRows);
      const db = asDbOrTx(await getTestDb());
      await expect(refreshRepairDocuments(db, "key")).rejects.toThrow(message);
      expect(await names("PRO")).toEqual(["kept"]);
    }
  );

  it("lists only the exact model's documents, in order (spec 2.6, 2.8, 3.3)", async () => {
    await refresh(
      row(PREMIUM, "schematic", { kind: "schematic" }),
      row(PREMIUM, "manual"),
      row(PRO, "pro manual")
    );
    expect(await names("PREM")).toEqual(["manual", "schematic"]);
    expect(await names("PRO")).toEqual(["pro manual"]);
    expect(await names("HOME")).toEqual([]);
  });

  describe("opening a document", () => {
    beforeEach(async () => {
      requestHeaders.current = new Headers({ "sec-fetch-mode": "navigate" });
      vi.mocked(checkDocumentOpenLimit).mockResolvedValue({
        success: true,
        limit: 100,
        remaining: 99,
        reset: 0,
      });
      const db = await getTestDb();
      await db.insert(repairDocuments).values(row(PREMIUM, "fil_1"));
    });
    const open = (
      initials: string,
      fileId: string
    ): Promise<React.JSX.Element> =>
      RepairDocumentPage({ params: Promise.resolve({ initials, fileId }) });

    it("forwards to Kineticist's file", async () => {
      vi.mocked(fetchDocumentLink).mockResolvedValue({
        ok: true,
        url: "https://files.test/a.pdf",
      });
      await expect(open("PREM", "fil_1")).rejects.toThrow(
        "REDIRECT https://files.test/a.pdf"
      );
      expect(fetchDocumentLink).toHaveBeenCalledWith(PREMIUM, "fil_1");
    });

    it("spends no request on a document the machine doesn't list", async () => {
      const page = await open("PRO", "fil_1");
      expect(renderToStaticMarkup(page)).toContain(
        "Kineticist did not provide this document"
      );
      expect(fetchDocumentLink).not.toHaveBeenCalled();
    });

    it("spends no request on a crawler", async () => {
      requestHeaders.current = new Headers();
      await expect(open("PREM", "fil_1")).rejects.toThrow("NOT_FOUND");
      expect(fetchDocumentLink).not.toHaveBeenCalled();
    });

    it("says when the viewer's limit is reached (spec 4.2)", async () => {
      vi.mocked(checkDocumentOpenLimit).mockResolvedValue({
        success: false,
        limit: 100,
        remaining: 0,
        reset: 0,
      });
      const page = await open("PREM", "fil_1");
      expect(renderToStaticMarkup(page)).toContain("Document limit reached");
      expect(fetchDocumentLink).not.toHaveBeenCalled();
    });
  });
});
