import "server-only";

import { and, eq } from "drizzle-orm";
import { getViewer } from "~/lib/auth/viewer";
import { issueFiltersFromState, type IssueFilters } from "~/lib/issues/filters";
import { buildWhereConditions } from "~/lib/issues/filters-queries";
import { formatIssueId } from "~/lib/issues/utils";
import { loadIssueViewWithMachineGroup } from "~/lib/issues/view/queries";
import { serializeIssueViewState } from "~/lib/issues/view/state";
import { toListSearchParams } from "~/lib/list-view/url-state";
import { resolveMachineGroupFilters } from "~/lib/machine-groups/filters";
import { listTags } from "~/lib/tags/tags";
import { loadMentionNames } from "~/lib/tiptap/mention-names";
import { applyMentionNames } from "~/lib/tiptap/types";
import type { IssueViewResult, IssueViewState } from "~/lib/types";
import { db } from "~/server/db";
import { userProfiles } from "~/server/db/schema";
import { printDescription } from "./description";
import {
  openIssueViewState,
  PRINT_DEFAULTS,
  PRINT_SETTINGS_PARAM,
  parsePrintSettings,
  printSettingsFromParam,
  type PrintFilters,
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
  /** The list's View Configuration as the list itself would run it. */
  listState: IssueViewState;
  /**
   * The list's canonical query, page and `view` reference included, for
   * Cancel and as the base of the print page's own address (9.2).
   */
  listQuery: string;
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

/**
 * Print filters as a query (issues-list 9.4): a filter the person did not
 * add leaves its field open, Status and Presence included, so print filters
 * only ever narrow the list.
 */
export function printIssueFilters(
  filters: PrintFilters,
  viewerId: string | null,
  /** The machines the print filters' Machine tag and Machine collection match. */
  machineGroup: readonly string[] | null
): IssueFilters {
  const {
    sort: _sort,
    dir: _dir,
    page: _page,
    pageSize: _pageSize,
    ...query
  } = issueFiltersFromState(
    { ...openIssueViewState(), ...filters },
    viewerId,
    machineGroup
  );
  return query;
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
 * matching the list's View Configuration across all pages and within its
 * scope, narrowed by the print filters, plus the settings to open with.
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
  const params = toListSearchParams(searchParams);
  const fromUrl = printSettingsFromParam(params.get(PRINT_SETTINGS_PARAM));
  params.delete(PRINT_SETTINGS_PARAM);

  const [{ result: view, machineGroup }, profile, tags] = await Promise.all([
    loadIssueViewWithMachineGroup({ searchParams: params, scope }),
    viewerId === null
      ? Promise.resolve(undefined)
      : db.query.userProfiles.findFirst({
          where: eq(userProfiles.id, viewerId),
          columns: { printIssueDefaults: true },
        }),
    loadTagTypes(),
  ]);
  const saved =
    profile?.printIssueDefaults == null
      ? null
      : parsePrintSettings(profile.printIssueDefaults);
  const chosen = fromUrl ?? saved ?? PRINT_DEFAULTS;
  // Machine tag and Machine collection print filters keep only tags that
  // exist and the person's own Collections, as the list's do
  // (collections-and-tags 12.4, 12.5).
  const printGroup = await resolveMachineGroupFilters(
    db,
    {
      tag: chosen.filters.tag ?? [],
      collection: chosen.filters.collection ?? [],
    },
    viewerId
  );
  const settings: PrintSettings = {
    ...chosen,
    filters: {
      ...chosen.filters,
      ...(chosen.filters.tag === undefined
        ? {}
        : { tag: printGroup.tag.values }),
      ...(chosen.filters.collection === undefined
        ? {}
        : { collection: printGroup.collection.values }),
    },
  };

  const listState = view.state;
  const {
    sort: _sort,
    dir: _dir,
    page: _page,
    pageSize: _pageSize,
    ...listFilters
  } = issueFiltersFromState(listState, viewerId, machineGroup);
  const isAdmin = viewer.role === "admin"; // permissions-audit-allow: SQL visibility flag for search, not a request gate
  const rows = await db.query.issues.findMany({
    where: and(
      ...buildWhereConditions(listFilters, db, { isAdmin, scope }),
      ...buildWhereConditions(
        printIssueFilters(
          settings.filters,
          viewerId,
          printGroup.machines?.map((machine) => machine.initials) ?? null
        ),
        db,
        {
          isAdmin,
        }
      )
    ),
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
    listState,
    // The list as it was: its page and its `view` reference too, so Cancel
    // reopens the same page under the same Applied View (9.2). The print
    // query above ignores the page and covers every one.
    listQuery: serializeIssueViewState(
      listState,
      params.get("view")
    ).toString(),
    options: {
      machineOptions: view.machineOptions,
      people: view.people,
      myMachines: view.myMachines,
      tagOptions: view.tagOptions,
      collectionOptions: view.collectionOptions,
    },
    issues,
    tagTypes: tags.types,
    settings,
    saved,
    signedIn: viewerId !== null,
    now: new Date().toISOString(),
  };
}
