import "server-only";

import { and, eq } from "drizzle-orm";
import { getViewer } from "~/lib/auth/viewer";
import { issueFiltersFromState } from "~/lib/issues/filters";
import { buildWhereConditions } from "~/lib/issues/filters-queries";
import { formatIssueId } from "~/lib/issues/utils";
import { loadIssueViewOptions } from "~/lib/issues/view/queries";
import { toListSearchParams } from "~/lib/list-view/url-state";
import { listTags } from "~/lib/tags/tags";
import { loadMentionNames } from "~/lib/tiptap/mention-names";
import { applyMentionNames } from "~/lib/tiptap/types";
import type { IssueViewResult, IssueViewState } from "~/lib/types";
import { db } from "~/server/db";
import { assertRowOwnership } from "~/server/db/response-integrity";
import { userProfiles } from "~/server/db/schema";
import { printDescription } from "./description";
import { parseIssuePrintQuery } from "./query";
import {
  PRINT_DEFAULTS,
  parsePrintSettings,
  type PrintSettings,
} from "./settings";
import type { PrintIssue, PrintTagType } from "./sheets";

/** The list being printed (issues-list 9.22). */
export interface PrintList {
  /** "Issues" on `/issues`, else the Collection's or Tag's name. */
  name: string;
  /** "Collection" or "Tag" on an Issues tab; null on `/issues`. */
  kind: "Collection" | "Tag" | null;
  /** The list's own path, such as `/c/abc/issues`. */
  path: string;
}

export interface IssuePrintData {
  list: PrintList;
  /**
   * The list's own query, page and `view` reference included, for Cancel
   * and as the base of the print page's own address (9.2).
   */
  listQuery: string;
  /** The print filters' query, once changed on this page; else null. */
  filtersQuery: string | null;
  /**
   * The print filters: a search and filters validated as the list validates
   * its own, opening as the list's (9.3).
   */
  filters: IssueViewState;
  /** Filter options, as the list offers them (issues-list 9.5). */
  options: Pick<
    IssueViewResult,
    | "machineOptions"
    | "people"
    | "myMachines"
    | "tagOptions"
    | "collectionOptions"
  >;
  issues: PrintIssue[];
  tagTypes: PrintTagType[];
  /** What Print options opens with (9.15). */
  settings: PrintSettings;
  /** The person's print defaults, or null (9.16, 9.17). */
  saved: PrintSettings | null;
  signedIn: boolean;
  /** When the page was built, for age groups and the footer (9.9, 9.31). */
  now: string;
}

/** Single-choice tag types and each machine's tag in them (issues-list 9.8). */
async function loadTagTypes(): Promise<{
  types: PrintTagType[];
  byMachine: Map<string, Record<string, string>>;
}> {
  const groups = await listTags(db);
  const types: PrintTagType[] = [];
  const byMachine = new Map<string, Record<string, string>>();
  for (const group of groups) {
    // Every automatic tag type is single-choice; a hand-applied one is when
    // marked so (collections-and-tags §1).
    if (group.kind === "untyped") continue;
    if (group.kind === "hand" && !group.type.exclusive) continue;
    const key =
      group.kind === "automatic"
        ? `auto-${group.type.id}`
        : `hand-${group.type.slug}`;
    types.push({
      key,
      name: group.kind === "automatic" ? group.type.label : group.type.name,
    });
    for (const tag of group.tags) {
      for (const machine of tag.machines) {
        const tags = byMachine.get(machine.initials) ?? {};
        tags[key] = tag.name;
        byMachine.set(machine.initials, tags);
      }
    }
  }
  return { types, byMachine };
}

/**
 * Everything Print options needs for one list (issues-list §9): every issue
 * matching the print filters across all pages and within the Surface's
 * scope, plus the settings to open with. The print filters replace the
 * list's own rather than narrowing them; the scope is not a filter and
 * always applies (9.1).
 */
export async function loadIssuePrint({
  searchParams,
  scope,
  list,
}: {
  searchParams: Record<string, string | string[] | undefined>;
  /** A Collection or Tag tab's machines; absent on `/issues`. */
  scope?: readonly string[] | undefined;
  list: PrintList;
}): Promise<IssuePrintData> {
  const viewer = await getViewer();
  const viewerId = viewer.userId ?? null;
  const query = parseIssuePrintQuery(toListSearchParams(searchParams));

  // The print filters run through the list's own pipeline, so a Machine tag
  // that does not exist or a Collection the person cannot open is dropped
  // as the list drops it (collections-and-tags 12.4, 12.5).
  // Print reads every matching issue itself, so it asks for the options only,
  // not a page of rows, a count, or the Summary Widget. Its issue query runs
  // beside the option reads, as soon as the filters are validated.
  const [{ state, options, alongside: rows }, profile, tags] =
    await Promise.all([
      loadIssueViewOptions(
        { searchParams: query.filterParams, scope },
        ({ state: validated, viewerId: id, isAdmin, machineGroup }) => {
          const {
            sort: _sort,
            dir: _dir,
            page: _page,
            pageSize: _pageSize,
            ...where
          } = issueFiltersFromState(validated, id, machineGroup);
          return db.query.issues.findMany({
            where: and(...buildWhereConditions(where, db, { isAdmin, scope })),
            with: {
              machine: {
                columns: { name: true, presenceStatus: true },
                with: {
                  owner: { columns: { name: true } },
                  invitedOwner: { columns: { name: true } },
                },
              },
              reportedByUser: { columns: { name: true } },
              invitedReporter: { columns: { name: true } },
              assignedToUser: { columns: { name: true } },
            },
          });
        }
      ),
      viewerId === null
        ? Promise.resolve(undefined)
        : db.query.userProfiles.findFirst({
            where: eq(userProfiles.id, viewerId),
            columns: { id: true, printIssueDefaults: true },
          }),
      loadTagTypes(),
    ]);
  if (viewerId !== null) {
    assertRowOwnership("issues.loadIssuePrint.printDefaults", profile, {
      id: viewerId,
    });
  }
  const saved =
    profile?.printIssueDefaults == null
      ? null
      : parsePrintSettings(profile.printIssueDefaults);
  const settings = query.settings ?? saved ?? PRINT_DEFAULTS;

  const filters = state;

  const mentionNames = await loadMentionNames(
    rows.map((row) => row.description)
  );
  const issues: PrintIssue[] = rows.map((row) => ({
    id: formatIssueId(row.machineInitials, row.issueNumber),
    initials: row.machineInitials,
    number: row.issueNumber,
    title: row.title,
    description: printDescription(
      applyMentionNames(row.description, mentionNames)
    ),
    machine: row.machine.name,
    status: row.status,
    severity: row.severity,
    priority: row.priority,
    frequency: row.frequency,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    assignee: row.assignedToUser?.name ?? null,
    reporter:
      row.reportedByUser?.name ??
      row.invitedReporter?.name ??
      row.reporterName ??
      "Anonymous",
    owner: row.machine.owner?.name ?? row.machine.invitedOwner?.name ?? null,
    presence: row.machine.presenceStatus,
    tags: tags.byMachine.get(row.machineInitials) ?? {},
  }));

  return {
    list,
    // The list as it was: its page and its `view` reference too, so Cancel
    // reopens the same page under the same Applied View (9.2). The print
    // query above ignores the page and covers every one.
    listQuery: query.listQuery,
    filtersQuery: query.filtersQuery,
    filters,
    options: {
      machineOptions: options.machineOptions,
      people: options.people,
      myMachines: options.myMachines,
      tagOptions: options.tagOptions,
      collectionOptions: options.collectionOptions,
    },
    issues,
    tagTypes: tags.types,
    settings,
    saved,
    signedIn: viewerId !== null,
    now: new Date().toISOString(),
  };
}
