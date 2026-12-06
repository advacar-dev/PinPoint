import { z } from "zod";
import { ISSUE_STATUS_VALUES } from "~/lib/issues/status-values";
import { ISSUE_VIEW_PRESET } from "~/lib/issues/view/config";
import { UUID_PATTERN } from "~/lib/list-view/url-state";
import { VALID_MACHINE_PRESENCE_STATUSES } from "~/lib/machines/presence";
import {
  ISSUE_FREQUENCY_VALUES,
  ISSUE_PRIORITY_VALUES,
  ISSUE_SEVERITY_VALUES,
  type IssueViewState,
} from "~/lib/types";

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
 * The filters a person can add for printing (issues-list 9.4): the Primary
 * and Secondary Filters, in the list's order (4.2, 4.3).
 */
export const PRINT_FILTER_KEYS = [
  "machine",
  "status",
  "severity",
  "assignee",
  "priority",
  "presence",
  "created",
  "updated",
  "frequency",
  "owner",
  "tag",
  "collection",
  "reporter",
  "watching",
] as const;
export type PrintFilterKey = (typeof PRINT_FILTER_KEYS)[number];

/** Print filters: only the filters a person added are present (§1). */
export type PrintFilters = Partial<Pick<IssueViewState, PrintFilterKey>>;

/**
 * Issue View state with every filter open, Status and Presence included:
 * what print filters narrow from, so they only ever narrow (issues-list 9.4).
 */
export function openIssueViewState(): IssueViewState {
  return {
    ...ISSUE_VIEW_PRESET,
    q: "",
    status: [],
    severity: [],
    priority: [],
    machine: [],
    assignee: [],
    presence: [],
    created: { from: null, to: null },
    updated: { from: null, to: null },
    frequency: [],
    owner: [],
    tag: [],
    collection: [],
    reporter: [],
    watching: false,
  };
}

/** What Print options holds besides the list itself (issues-list 9.6–9.14). */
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
  filters: PrintFilters;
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
  filters: {},
};

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const range = z.object({ from: day.nullable(), to: day.nullable() });
const people = z.array(z.string().min(1).max(64)).max(500);
const tagKey = z.string().min(1).max(120).nullable();

const printFiltersSchema = z.object({
  machine: z
    .array(z.string().regex(/^[A-Z0-9]{2,6}$/))
    .max(500)
    .optional(),
  status: z.array(z.enum(ISSUE_STATUS_VALUES)).optional(),
  severity: z.array(z.enum(ISSUE_SEVERITY_VALUES)).optional(),
  assignee: people.optional(),
  priority: z.array(z.enum(ISSUE_PRIORITY_VALUES)).optional(),
  presence: z.array(z.enum(VALID_MACHINE_PRESENCE_STATUSES)).optional(),
  created: range.optional(),
  updated: range.optional(),
  frequency: z.array(z.enum(ISSUE_FREQUENCY_VALUES)).optional(),
  owner: people.optional(),
  // Whether each still names a tag or one of the person's Collections is the
  // server's check when the list is printed (collections-and-tags 12.4, 12.5).
  tag: z.array(z.string().min(1).max(200)).max(500).optional(),
  collection: z.array(z.string().regex(UUID_PATTERN)).max(500).optional(),
  reporter: people.optional(),
  watching: z.boolean().optional(),
});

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
  filters: printFiltersSchema,
});

/** Drops keys zod adds as `undefined`, so a filter is present only when set. */
function definedFilters(
  filters: z.output<typeof printFiltersSchema>
): PrintFilters {
  const result: PrintFilters = {};
  for (const key of PRINT_FILTER_KEYS) {
    if (filters[key] !== undefined)
      Object.assign(result, { [key]: filters[key] });
  }
  return result;
}

/**
 * Print settings from untrusted JSON: a stored print default or the print
 * page's URL. Null when the value does not hold valid settings, as a
 * stored value from before an options change may not (9.15).
 */
export function parsePrintSettings(value: unknown): PrintSettings | null {
  const parsed = printSettingsSchema.safeParse(value);
  if (!parsed.success) return null;
  return { ...parsed.data, filters: definedFilters(parsed.data.filters) };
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

/** Whether two settings print the same, for "Saved as my defaults" (9.17). */
export function samePrintSettings(a: PrintSettings, b: PrintSettings): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/**
 * Whether a print filter's value narrows nothing: no values chosen, a date
 * range with neither end, or Watching off. Such a filter prints the same as
 * no filter (issues-list 9.4).
 */
function narrowsNothing(
  value: NonNullable<PrintFilters[PrintFilterKey]>
): boolean {
  if (typeof value === "boolean") return !value;
  if (Array.isArray(value)) return value.length === 0;
  return value.from === null && value.to === null;
}

/**
 * A stable form of the settings: only the filters that narrow something, in
 * the list's order with their values sorted, so the same effective choices
 * compare equal however they were made (9.17, 9.32).
 */
export function canonical(settings: PrintSettings): PrintSettings {
  const filters: PrintFilters = {};
  for (const key of PRINT_FILTER_KEYS) {
    const value = settings.filters[key];
    if (value === undefined || narrowsNothing(value)) continue;
    Object.assign(filters, {
      [key]: Array.isArray(value) ? [...value].sort() : value,
    });
  }
  return { ...settings, filters };
}
