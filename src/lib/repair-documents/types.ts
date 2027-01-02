/**
 * Repair documents: the manuals, schematics, parts lists, and instruction
 * cards Kineticist hosts for a machine's model. PinPoint keeps a list of them,
 * never the files. Spec: docs/feature-specs/repair-documents.md.
 */

/**
 * The kinds PinPoint lists, in Kineticist's own vocabulary and in display
 * order (spec 3.3). Kineticist's `rom` kind is deliberately absent: PinPoint
 * never stores or lists ROM files (spec 2.7).
 */
export const REPAIR_DOCUMENT_KINDS = [
  "manual",
  "schematic",
  "parts_list",
  "instruction_card",
] as const;
export type RepairDocumentKind = (typeof REPAIR_DOCUMENT_KINDS)[number];

/** Names for the kinds, as each row shows them (spec 3.1). */
export const REPAIR_DOCUMENT_KIND_LABELS: Record<RepairDocumentKind, string> = {
  manual: "Manual",
  schematic: "Schematic",
  parts_list: "Parts list",
  instruction_card: "Instruction card",
};

/** One document listed for one model, as the stored list holds it. */
export interface RepairDocumentRow {
  /** The model's full OPDB id, alias part included. */
  opdbId: string;
  /** Kineticist's own file id. */
  fileId: string;
  name: string;
  kind: RepairDocumentKind;
  /** File extension, lower case; empty when Kineticist gives none. */
  format: string;
  sizeBytes: number | null;
}

/** What the section needs to show one document. */
export type RepairDocument = Omit<RepairDocumentRow, "opdbId">;

/** Display order: by kind, then by name within a kind (spec 3.3). */
export function compareRepairDocuments(
  a: RepairDocument,
  b: RepairDocument
): number {
  return (
    REPAIR_DOCUMENT_KINDS.indexOf(a.kind) -
      REPAIR_DOCUMENT_KINDS.indexOf(b.kind) ||
    a.name.localeCompare(b.name, "en", { numeric: true })
  );
}

/** `388 KB`, `10.8 MB`: decimal units, as file managers and browsers show. */
export function formatFileSize(bytes: number): string {
  if (bytes < 999_500) {
    return `${String(Math.max(1, Math.round(bytes / 1_000)))} KB`;
  }
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** The row's second line: kind, format, and size, leaving out what is unknown. */
export function repairDocumentDetail(document: RepairDocument): string {
  return [
    REPAIR_DOCUMENT_KIND_LABELS[document.kind],
    document.format.toUpperCase(),
    document.sizeBytes === null ? "" : formatFileSize(document.sizeBytes),
  ]
    .filter((part) => part !== "")
    .join(" · ");
}
