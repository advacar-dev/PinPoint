import {
  FREQUENCY_CONFIG,
  PRIORITY_CONFIG,
  SEVERITY_CONFIG,
  STATUS_CONFIG,
  STATUS_GROUPS,
} from "~/lib/issues/status";
import type { IssueStatus } from "~/lib/issues/status-values";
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
  /** The description's first paragraph as plain text; may be empty. */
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

const ALPHABETICAL = ["A–Z", "Z–A"] as const;
const NEWEST = ["Newest first", "Oldest first"] as const;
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
    directions: ["Earliest stage first", "Latest stage first"],
  },
  severity: {
    label: "Severity",
    key: (issue) => issue.severity,
    rank: SEVERITY_RANK,
    heading: severityLabel,
    directions: ["Most severe first", "Least severe first"],
  },
  priority: {
    label: "Priority",
    key: (issue) => issue.priority,
    rank: PRIORITY_RANK,
    heading: (key) => `${priorityLabel(key)} priority`,
    directions: ["Highest first", "Lowest first"],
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
    directions: ["Most frequent first", "Least frequent first"],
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
    directions: ["On the Floor first", "Removed first"],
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

/** The Order line of the sheet header (issues-list 9.22). */
export function orderParts(
  settings: PrintSettings,
  tagTypes: readonly PrintTagType[]
): { name: string; value: string }[] {
  const parts: { name: string; value: string }[] = [];
  const grouped =
    settings.groupBy !== null &&
    !(
      settings.splitBy !== null &&
      fieldDef(settings.groupBy, settings.groupTag, tagTypes).label ===
        fieldDef(settings.splitBy, settings.splitTag, tagTypes).label
    );
  if (settings.groupBy !== null && grouped) {
    parts.push({
      name: "Grouped by",
      value: fieldDef(settings.groupBy, settings.groupTag, tagTypes).label,
    });
  }
  const sort = fieldDef(settings.sortBy, settings.sortTag, tagTypes);
  const direction = directionLabels(settings.sortBy)[settings.reverse ? 1 : 0];
  parts.push({
    name: "Sorted by",
    value: `${sort.label}, ${lower(direction)}`,
  });
  if (settings.splitBy !== null) {
    parts.push({
      name: "Pages split by",
      value: fieldDef(settings.splitBy, settings.splitTag, tagTypes).label,
    });
  }
  return parts;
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
 * The preview's pages (issues-list 9.19), filled by estimated heights in
 * CSS pixels on a Letter page. The real print uses the browser's own page
 * breaks, so this is a close preview rather than an exact one.
 */
export function previewPages(
  splits: readonly PrintSplit[],
  settings: Pick<PrintSettings, "description" | "notes">
): PreviewPage[] {
  const rowHeight = settings.description ? (settings.notes ? 84 : 70) : 52;
  const headingHeight = 48;
  const pages: PreviewPage[] = [];
  splits.forEach((split, splitIndex) => {
    let page: PreviewPage = { split: splitIndex, isStart: true, sections: [] };
    let used = 0;
    let budget = 790;
    pages.push(page);
    for (const section of split.sections) {
      let part: PrintSection | null = null;
      for (const issue of section.issues) {
        const need =
          rowHeight + (part === null && section.heading ? headingHeight : 0);
        if (used + need > budget && used > 0) {
          page = { split: splitIndex, isStart: false, sections: [] };
          pages.push(page);
          used = 0;
          budget = 900;
          part = null;
        }
        if (part === null) {
          part = { heading: section.heading, issues: [] };
          page.sections.push(part);
          if (section.heading) used += headingHeight;
        }
        part.issues.push(issue);
        used += rowHeight;
      }
    }
  });
  return pages;
}
