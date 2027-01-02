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
