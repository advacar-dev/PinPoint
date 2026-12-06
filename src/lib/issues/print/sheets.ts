import {
  FREQUENCY_CONFIG,
  PRIORITY_CONFIG,
  SEVERITY_CONFIG,
  STATUS_CONFIG,
  STATUS_GROUPS,
} from "~/lib/issues/status";
import type { IssueStatus } from "~/lib/issues/status-values";
import { ISSUE_VIEW_SORTS } from "~/lib/issues/view/config";
import { ISSUE_STATUS_ORDER } from "~/lib/issues/view/state";
import {
  getMachinePresenceLabel,
  MACHINE_PRESENCE_RANK,
  VALID_MACHINE_PRESENCE_STATUSES,
  type MachinePresenceStatus,
} from "~/lib/machines/presence";
import { siteDayOf } from "~/lib/time-zone";
import {
  ISSUE_FREQUENCY_VALUES,
  ISSUE_PRIORITY_VALUES,
  ISSUE_SEVERITY_VALUES,
  type IssueFrequency,
  type IssuePriority,
  type IssueSeverity,
  type IssueViewSortDirection,
  type IssueViewSortField,
} from "~/lib/types";
import type {
  PrintGroupField,
  PrintSettings,
  PrintSortField,
} from "./settings";

/** One issue as Print options needs it: plain, serializable values. */
export interface PrintIssue {
  /** Formatted, such as "AFM-41". */
  id: string;
  initials: string;
  number: number;
  title: string;
  /** The whole description as plain text, a line per block; may be empty. */
  description: string;
  machine: string;
  status: IssueStatus;
  severity: IssueSeverity;
  priority: IssuePriority;
  frequency: IssueFrequency;
  /** ISO instants. */
  createdAt: string;
  updatedAt: string;
  /** Null when unassigned. */
  assignee: string | null;
  reporter: string;
  /** Null when the machine has no owner. */
  owner: string | null;
  presence: MachinePresenceStatus;
  /** Tag type key to the machine's tag of that single-choice type. */
  tags: Readonly<Record<string, string>>;
}

/** A single-choice tag type Machine tag can use (issues-list 9.8). */
export interface PrintTagType {
  key: string;
  name: string;
}

export type StatusMark = "new" | "in_progress" | "closed";

const NONE = "\u0000none";
const AGE_BUCKETS = [
  "Today",
  "Yesterday",
  "This week",
  "This month",
  "Over a month ago",
] as const;

/** Whole site days between two instants' calendar days (issues-list 4.8). */
function siteDaysBetween(earlier: string, now: Date): number {
  const toUtc = (day: string): number => Date.parse(`${day}T00:00:00Z`);
  return Math.round(
    (toUtc(siteDayOf(now)) - toUtc(siteDayOf(new Date(earlier)))) / 86_400_000
  );
}

/** How long ago, as a Created or Updated group (issues-list 9.9). */
export function ageBucket(instant: string, now: Date): string {
  const days = siteDaysBetween(instant, now);
  if (days <= 0) return AGE_BUCKETS[0];
  if (days === 1) return AGE_BUCKETS[1];
  if (days <= 7) return AGE_BUCKETS[2];
  if (days <= 30) return AGE_BUCKETS[3];
  return AGE_BUCKETS[4];
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** A site day as "Dec 3", or "Dec 3, 2025" outside the current year. */
export function shortDay(instant: string, now: Date): string {
  const [year, month, dayOfMonth] = siteDayOf(new Date(instant))
    .split("-")
    .map(Number);
  const label = `${MONTHS[(month ?? 1) - 1] ?? ""} ${dayOfMonth ?? ""}`;
  return siteDayOf(now).startsWith(`${year ?? ""}-`)
    ? label
    : `${label}, ${year ?? ""}`;
}

/** The status group mark a status prints with (issues-list 9.27). */
export function statusMark(status: IssueStatus): StatusMark {
  if (STATUS_GROUPS.new.some((value) => value === status)) return "new";
  if (STATUS_GROUPS.in_progress.some((value) => value === status)) {
    return "in_progress";
  }
  return "closed";
}

const rankOf = <T extends string>(values: readonly T[]): Map<string, number> =>
  new Map<string, number>(values.map((value, index) => [value, index]));

// Field orders (issues-list 9.10): most severe, highest, most frequent first.
const STATUS_RANK = rankOf(ISSUE_STATUS_ORDER);
const SEVERITY_RANK = rankOf([...ISSUE_SEVERITY_VALUES].reverse());
const PRIORITY_RANK = rankOf([...ISSUE_PRIORITY_VALUES].reverse());
const FREQUENCY_RANK = rankOf([...ISSUE_FREQUENCY_VALUES].reverse());
const AGE_RANK = rankOf(AGE_BUCKETS);
const PRESENCE_RANK = new Map<string, number>(
  Object.entries(MACHINE_PRESENCE_RANK)
);

/** Each value's label, for turning a group key back into words. */
function labels<T extends string>(
  values: readonly T[],
  label: (value: T) => string
): (key: string) => string {
  const map = new Map<string, string>(
    values.map((value) => [value, label(value)])
  );
  return (key) => map.get(key) ?? key;
}
const statusLabel = labels(ISSUE_STATUS_ORDER, (v) => STATUS_CONFIG[v].label);
const severityLabel = labels(
  ISSUE_SEVERITY_VALUES,
  (v) => SEVERITY_CONFIG[v].label
);
const priorityLabel = labels(
  ISSUE_PRIORITY_VALUES,
  (v) => PRIORITY_CONFIG[v].label
);
const frequencyLabel = labels(
  ISSUE_FREQUENCY_VALUES,
  (v) => FREQUENCY_CONFIG[v].label
);
const presenceLabel = labels(
  VALID_MACHINE_PRESENCE_STATUSES,
  getMachinePresenceLabel
);

interface FieldDef {
  label: string;
  /** The group value an issue falls in; NONE for no value. */
  key: (issue: PrintIssue, now: Date) => string;
  /** Group order; absent orders names alphabetically with NONE last. */
  rank?: ReadonlyMap<string, number>;
  heading: (key: string) => string;
  /** Sort order within groups, when it differs from the group order. */
  compare?: (a: PrintIssue, b: PrintIssue) => number;
  directions: readonly [string, string];
}

/**
 * Direction's two choices in the list's own words (issues-list 5.1, 9.12),
 * capitalized, with the field's default direction first.
 */
function listWords(
  field: IssueViewSortField,
  first: IssueViewSortDirection
): readonly [string, string] {
  const words = ISSUE_VIEW_SORTS[field].directionLabels;
  const capital = (text: string): string =>
    text.charAt(0).toUpperCase() + text.slice(1);
  return [
    capital(words[first]),
    capital(words[first === "asc" ? "desc" : "asc"]),
  ];
}
/** Names: A–Z, then Z–A. */
const ALPHABETICAL = listWords("assignee", "asc");
/** Dates: Newest, then Oldest. */
const NEWEST = listWords("created", "desc");
/** Ranked fields, in their own order (9.10) first: Highest, then Lowest. */
const HIGHEST = listWords("severity", "desc");
const lower = (text: string): string =>
  text.charAt(0).toLowerCase() + text.slice(1);
const byInstant =
  (pick: (issue: PrintIssue) => string) =>
  (a: PrintIssue, b: PrintIssue): number =>
    Date.parse(pick(b)) - Date.parse(pick(a));

const FIELDS: Record<Exclude<PrintGroupField, "tag">, FieldDef> = {
  machine: {
    label: "Machine",
    key: (issue) => issue.machine,
    heading: (key) => key,
    directions: ALPHABETICAL,
  },
  status: {
    label: "Status",
    key: (issue) => issue.status,
    rank: STATUS_RANK,
    heading: statusLabel,
    directions: HIGHEST,
  },
  severity: {
    label: "Severity",
    key: (issue) => issue.severity,
    rank: SEVERITY_RANK,
    heading: severityLabel,
    directions: HIGHEST,
  },
  priority: {
    label: "Priority",
    key: (issue) => issue.priority,
    rank: PRIORITY_RANK,
    heading: (key) => `${priorityLabel(key)} priority`,
    directions: HIGHEST,
  },
  created: {
    label: "Created",
    key: (issue, now) => ageBucket(issue.createdAt, now),
    rank: AGE_RANK,
    heading: (key) => `Created ${lower(key)}`,
    compare: byInstant((issue) => issue.createdAt),
    directions: NEWEST,
  },
  updated: {
    label: "Updated",
    key: (issue, now) => ageBucket(issue.updatedAt, now),
    rank: AGE_RANK,
    heading: (key) => `Updated ${lower(key)}`,
    compare: byInstant((issue) => issue.updatedAt),
    directions: NEWEST,
  },
  assignee: {
    label: "Assignee",
    key: (issue) => issue.assignee ?? NONE,
    heading: (key) => (key === NONE ? "Unassigned" : `Assigned to ${key}`),
    directions: ALPHABETICAL,
  },
  frequency: {
    label: "Frequency",
    key: (issue) => issue.frequency,
    rank: FREQUENCY_RANK,
    heading: (key) =>
      key === "not_specified" ? "Frequency not specified" : frequencyLabel(key),
    directions: HIGHEST,
  },
  reporter: {
    label: "Reporter",
    key: (issue) => issue.reporter,
    heading: (key) => `Reported by ${key}`,
    directions: ALPHABETICAL,
  },
  owner: {
    label: "Machine owner",
    key: (issue) => issue.owner ?? NONE,
    heading: (key) => (key === NONE ? "No owner" : `Owned by ${key}`),
    directions: ALPHABETICAL,
  },
  presence: {
    label: "Machine presence",
    key: (issue) => issue.presence,
    rank: PRESENCE_RANK,
    heading: presenceLabel,
    directions: HIGHEST,
  },
};

function tagField(type: PrintTagType | undefined): FieldDef {
  const name = type?.name ?? "Tag";
  return {
    label: `Machine tag (${name})`,
    key: (issue) => (type ? (issue.tags[type.key] ?? NONE) : NONE),
    heading: (key) => (key === NONE ? `No ${name} tag` : key),
    directions: ALPHABETICAL,
  };
}

const ID_FIELD: FieldDef = {
  label: "Issue ID",
  key: (issue) => issue.id,
  heading: (key) => key,
  compare: (a, b) => byIssueId(a, b),
  directions: ALPHABETICAL,
};

function fieldDef(
  field: PrintSortField,
  tag: string | null,
  tagTypes: readonly PrintTagType[]
): FieldDef {
  if (field === "id") return ID_FIELD;
  if (field === "tag") {
    return tagField(tagTypes.find((type) => type.key === tag) ?? tagTypes[0]);
  }
  return FIELDS[field];
}

/** The label a field shows in the Order controls and on the sheet. */
export function fieldLabel(field: PrintSortField): string {
  if (field === "id") return ID_FIELD.label;
  if (field === "tag") return "Machine tag";
  return FIELDS[field].label;
}

/** Direction's two choices for the sorted field (issues-list 9.12). */
export function directionLabels(
  field: PrintSortField
): readonly [string, string] {
  if (field === "id" || field === "tag") return ALPHABETICAL;
  return FIELDS[field].directions;
}

/** Issue ID order (issues-list 5.3): initials, then number. */
export function byIssueId(a: PrintIssue, b: PrintIssue): number {
  return a.initials.localeCompare(b.initials) || a.number - b.number;
}

function keyOrder(def: FieldDef): (a: string, b: string) => number {
  const { rank } = def;
  if (rank) return (a, b) => (rank.get(a) ?? 99) - (rank.get(b) ?? 99);
  return (a, b) =>
    Number(a === NONE) - Number(b === NONE) || a.localeCompare(b);
}

function comparator(
  def: FieldDef,
  reverse: boolean,
  now: Date
): (a: PrintIssue, b: PrintIssue) => number {
  const order = keyOrder(def);
  const sign = reverse ? -1 : 1;
  return (a, b) =>
    sign *
      (def.compare
        ? def.compare(a, b)
        : order(def.key(a, now), def.key(b, now))) || byIssueId(a, b);
}

export interface PrintSection {
  /** Null when the issues are not grouped. */
  heading: string | null;
  issues: PrintIssue[];
}

export interface PrintSplit {
  /** The split value's title, or null when pages are not split. */
  title: string | null;
  count: number;
  sections: PrintSection[];
}

function bucket(
  issues: readonly PrintIssue[],
  def: FieldDef,
  now: Date
): { key: string; issues: PrintIssue[] }[] {
  const groups = new Map<string, PrintIssue[]>();
  for (const issue of issues) {
    const key = def.key(issue, now);
    groups.set(key, [...(groups.get(key) ?? []), issue]);
  }
  return [...groups.keys()]
    .sort(keyOrder(def))
    .map((key) => ({ key, issues: groups.get(key) ?? [] }));
}

/**
 * The issues as printed (issues-list 9.10–9.13): sorted, split into pages
 * by Split pages by, and grouped by Group by. Always at least one split, so
 * an empty list still prints its header.
 */
export function buildPrintSplits(
  issues: readonly PrintIssue[],
  settings: PrintSettings,
  tagTypes: readonly PrintTagType[],
  now: Date
): PrintSplit[] {
  const sorted = [...issues].sort(
    comparator(
      fieldDef(settings.sortBy, settings.sortTag, tagTypes),
      settings.reverse,
      now
    )
  );
  const group =
    settings.groupBy === null
      ? null
      : fieldDef(settings.groupBy, settings.groupTag, tagTypes);
  const split =
    settings.splitBy === null
      ? null
      : fieldDef(settings.splitBy, settings.splitTag, tagTypes);
  // Grouping by the field the pages are split by repeats each page's title.
  const grouping = group && split && group.label === split.label ? null : group;

  const sectionsOf = (list: PrintIssue[]): PrintSection[] =>
    grouping
      ? bucket(list, grouping, now).map((b) => ({
          heading: grouping.heading(b.key),
          issues: b.issues,
        }))
      : [{ heading: null, issues: list }];

  if (!split || sorted.length === 0) {
    return [
      { title: null, count: sorted.length, sections: sectionsOf(sorted) },
    ];
  }
  return bucket(sorted, split, now).map((b) => ({
    title: split.heading(b.key),
    count: b.issues.length,
    sections: sectionsOf(b.issues),
  }));
}

/** Whether a row shows the Created date rather than Updated (9.26). */
export function showsCreatedDate(settings: PrintSettings): boolean {
  return [settings.groupBy, settings.splitBy, settings.sortBy].includes(
    "created"
  );
}

/** Whether rows leave the machine off (9.25). */
export function omitsMachine(settings: PrintSettings): boolean {
  return settings.groupBy === "machine" || settings.splitBy === "machine";
}

export interface PreviewPage {
  /** Index into the splits. */
  split: number;
  /** The first page of its split, which prints the header (9.22, 9.23). */
  isStart: boolean;
  sections: PrintSection[];
}

/**
 * The heights, in CSS pixels on a Letter page, that the preview's pages are
 * filled by. Measured from the rendered sheets, or estimated before they are.
 */
export interface SheetHeights {
  /** What a page's header and body share, above its footer. */
  page: number;
  /** A split's header, with the space between it and the body (9.22, 9.23). */
  header: (split: number) => number;
  /** A group's heading (9.30). */
  heading: (heading: string) => number;
  /** The space between two groups on one page. */
  gap: number;
  /** One issue's row. */
  row: (issue: PrintIssue) => number;
}

/**
 * The preview's pages (issues-list 9.19), filled by `heights`. Each split
 * starts a page; a group continuing onto a page repeats its heading (9.30);
 * a heading never ends a page without a row under it; and a row taller than
 * a page still gets a page of its own.
 */
export function paginateSheets(
  splits: readonly PrintSplit[],
  heights: SheetHeights
): PreviewPage[] {
  const pages: PreviewPage[] = [];
  splits.forEach((split, splitIndex) => {
    let page: PreviewPage = { split: splitIndex, isStart: true, sections: [] };
    let used = heights.header(splitIndex);
    pages.push(page);
    for (const section of split.sections) {
      let part: PrintSection | null = null;
      const opening =
        section.heading === null ? 0 : heights.heading(section.heading);
      for (const issue of section.issues) {
        const row = heights.row(issue);
        // A group's first row on a page brings its heading, and the gap
        // after any group above it.
        const lead =
          part === null
            ? opening + (page.sections.length > 0 ? heights.gap : 0)
            : 0;
        if (used + lead + row > heights.page && page.sections.length > 0) {
          page = { split: splitIndex, isStart: false, sections: [] };
          pages.push(page);
          used = opening + row;
          part = null;
        } else {
          used += lead + row;
        }
        if (part === null) {
          part = { heading: section.heading, issues: [] };
          page.sections.push(part);
        }
        part.issues.push(issue);
      }
    }
  });
  return pages;
}

/** Heights estimated from the Include choices, before the sheets are measured. */
export function estimatedSheetHeights(
  settings: Pick<PrintSettings, "description" | "notes">
): SheetHeights {
  const row = settings.description ? (settings.notes ? 84 : 70) : 52;
  return {
    page: 940,
    header: () => 110,
    heading: () => 30,
    gap: 18,
    row: () => row,
  };
}

/** The preview's pages by estimated heights (issues-list 9.19). */
export function previewPages(
  splits: readonly PrintSplit[],
  settings: Pick<PrintSettings, "description" | "notes">
): PreviewPage[] {
  return paginateSheets(splits, estimatedSheetHeights(settings));
}
