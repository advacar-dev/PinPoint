import { describe, expect, it } from "vitest";
import {
  compareRepairDocuments,
  repairDocumentDetail,
  type RepairDocument,
} from "./types";

const doc = (over: Partial<RepairDocument>): RepairDocument => ({
  fileId: "fil_1",
  name: "Manual",
  kind: "manual",
  format: "pdf",
  sizeBytes: 10_782_695,
  ...over,
});

describe("repairDocumentDetail (spec repair-documents 3.1)", () => {
  it.each([
    [doc({}), "Manual · PDF · 10.8 MB"],
    [
      doc({ kind: "parts_list", format: "txt", sizeBytes: 213_150 }),
      "Parts list · TXT · 213 KB",
    ],
    [doc({ sizeBytes: 999_600 }), "Manual · PDF · 1.0 MB"],
    [doc({ sizeBytes: 12 }), "Manual · PDF · 1 KB"],
    [doc({ kind: "schematic", sizeBytes: null }), "Schematic · PDF"],
    [
      doc({ kind: "instruction_card", format: "", sizeBytes: null }),
      "Instruction card",
    ],
  ])("describes %o", (document, expected) => {
    expect(repairDocumentDetail(document)).toBe(expected);
  });
});

it("orders by kind, then by name (spec 3.3)", () => {
  const sorted = [
    doc({ kind: "instruction_card", name: "Cards" }),
    doc({ kind: "parts_list", name: "Parts" }),
    doc({ kind: "schematic", name: "Board 10" }),
    doc({ kind: "schematic", name: "Board 2" }),
    doc({ kind: "manual", name: "Zebra" }),
    doc({ kind: "manual", name: "apple" }),
  ].sort(compareRepairDocuments);
  expect(sorted.map((d) => d.name)).toEqual([
    "apple",
    "Zebra",
    "Board 2",
    "Board 10",
    "Parts",
    "Cards",
  ]);
});
