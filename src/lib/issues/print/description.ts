import { docToPlainText, type ProseMirrorDoc } from "~/lib/tiptap/types";

/**
 * An issue's whole description as the sheet prints it (issues-list 9.14,
 * 9.29): plain text with each paragraph, heading, list item, and hard break
 * on its own line, blank lines dropped, and mentions as their labels. The
 * sheet clamps it to three lines.
 */
export function printDescription(
  doc: ProseMirrorDoc | string | null | undefined
): string {
  return docToPlainText(doc)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join("\n");
}
