import { z } from "zod";

/**
 * The fields Group by and Split pages by offer (issues-list 9.7), in the
 * order the controls list them. Sort by offers the same plus Issue ID.
 */
export const PRINT_GROUP_FIELDS = [
  "machine",
  "status",
  "severity",
  "priority",
  "created",
  "updated",
  "assignee",
  "frequency",
  "reporter",
  "owner",
  "presence",
  "tag",
] as const;
export type PrintGroupField = (typeof PRINT_GROUP_FIELDS)[number];

export const PRINT_SORT_FIELDS = [...PRINT_GROUP_FIELDS, "id"] as const;
export type PrintSortField = (typeof PRINT_SORT_FIELDS)[number];

/**
 * Print options' ordering and Include choices (issues-list 9.6–9.14): what
 * print defaults save (9.16). Print filters are not among them; they live
 * in the print page's address beside the list's own query.
 */
export interface PrintSettings {
  /** Null is None. */
  groupBy: PrintGroupField | null;
  /** The tag type key when grouping by Machine tag (9.8). */
  groupTag: string | null;
  sortBy: PrintSortField;
  sortTag: string | null;
  /** The second of Direction's two choices (9.12). */
  reverse: boolean;
  /** Null is None. */
  splitBy: PrintGroupField | null;
  splitTag: string | null;
  description: boolean;
  notes: boolean;
}

/** Print options' defaults for a person with no print defaults (9.15). */
export const PRINT_DEFAULTS: PrintSettings = {
  groupBy: "machine",
  groupTag: null,
  sortBy: "created",
  sortTag: null,
  reverse: false,
  splitBy: null,
  splitTag: null,
  description: false,
  notes: true,
};

const tagKey = z.string().min(1).max(120).nullable();

export const printSettingsSchema = z.object({
  groupBy: z.enum(PRINT_GROUP_FIELDS).nullable(),
  groupTag: tagKey,
  sortBy: z.enum(PRINT_SORT_FIELDS),
  sortTag: tagKey,
  reverse: z.boolean(),
  splitBy: z.enum(PRINT_GROUP_FIELDS).nullable(),
  splitTag: tagKey,
  description: z.boolean(),
  notes: z.boolean(),
});

/**
 * The settings alone, in one key order, so the same choices compare equal
 * however they were made and a save stores nothing else (9.16, 9.17, 9.32).
 */
export function canonical(settings: PrintSettings): PrintSettings {
  return {
    groupBy: settings.groupBy,
    groupTag: settings.groupTag,
    sortBy: settings.sortBy,
    sortTag: settings.sortTag,
    reverse: settings.reverse,
    splitBy: settings.splitBy,
    splitTag: settings.splitTag,
    description: settings.description,
    notes: settings.notes,
  };
}

/**
 * Print settings from untrusted JSON: a stored print default or the print
 * page's URL. Null when the value does not hold valid settings, as a
 * stored value from before an options change may not (9.15). Anything else
 * it holds is dropped, such as the print filters a print default saved
 * before print filters stopped being saved (9.16).
 */
export function parsePrintSettings(value: unknown): PrintSettings | null {
  const parsed = printSettingsSchema.safeParse(value);
  return parsed.success ? canonical(parsed.data) : null;
}

/** The URL parameter that carries Print options' settings. */
export const PRINT_SETTINGS_PARAM = "print";

/** Print settings from the print page's URL, or null when it holds none. */
export function printSettingsFromParam(
  raw: string | null
): PrintSettings | null {
  if (raw === null || raw.length > 8000) return null;
  try {
    return parsePrintSettings(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Whether two settings print the same, for "Saved as default" (9.17). */
export function samePrintSettings(a: PrintSettings, b: PrintSettings): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}
