/**
 * How a hand-applied tag type is marked wherever it shows (spec
 * collections-and-tags 7.10): single choice when a machine holds at most one
 * of its tags, multiple choice otherwise.
 */
export type TagTypeChoiceLabel = "Single choice" | "Multiple choice";

export function tagTypeChoiceLabel(exclusive: boolean): TagTypeChoiceLabel {
  return exclusive ? "Single choice" : "Multiple choice";
}

/** "Location · Single choice": a tag type named with its marking. */
export function tagTypeWithChoice(name: string, exclusive: boolean): string {
  return `${name} · ${tagTypeChoiceLabel(exclusive)}`;
}

/** "No tags", "1 tag", "5 tags". */
export function tagCountPhrase(count: number): string {
  if (count === 0) return "No tags";
  return `${String(count)} ${count === 1 ? "tag" : "tags"}`;
}
