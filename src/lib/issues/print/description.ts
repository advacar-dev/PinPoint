import { docToPlainText, type ProseMirrorDoc } from "~/lib/tiptap/types";

/**
 * An issue's whole description as the sheet prints it (issues-list 9.14,
 * 9.29): plain text with each paragraph, heading, list item, and hard break
 * on its own line, blank lines dropped, and mentions as their labels. The
 * sheet clamps it to three lines, so only what three lines can hold is sent:
 * the first three lines, at most {@link MAX_PRINT_DESCRIPTION} characters,
 * ending in "…" when anything was cut.
 */
/** The most lines and characters three printed lines can show. */
const MAX_LINES = 3;
export const MAX_PRINT_DESCRIPTION = 600;

export function printDescription(
  doc: ProseMirrorDoc | string | null | undefined
): string {
  const lines = docToPlainText(doc)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const text = lines.slice(0, MAX_LINES).join("\n");
  if (text.length > MAX_PRINT_DESCRIPTION) {
    return `${text.slice(0, MAX_PRINT_DESCRIPTION).trimEnd()}…`;
  }
  return lines.length > MAX_LINES ? `${text}…` : text;
}
