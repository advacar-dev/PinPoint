"use server";

import { and } from "drizzle-orm";
import { createPublicAction, type PublicActionResult } from "~/lib/actions";
import { siteDayOf } from "~/lib/time-zone";
import { db } from "~/server/db";
import { ok, err } from "~/lib/result";
import {
  buildWhereConditions,
  buildOrderBy,
} from "~/lib/issues/filters-queries";
import type { IssueFilters } from "~/lib/issues/filters";
import { issueFiltersForExport } from "~/lib/issues/view/queries";
import { generateCsv } from "~/lib/export/csv";
import { extractFirstParagraph } from "~/lib/tiptap/first-paragraph";
import { loadMentionNames } from "~/lib/tiptap/mention-names";
import { applyMentionNames } from "~/lib/tiptap/types";
import {
  getIssueStatusLabel,
  getIssueSeverityLabel,
  getIssuePriorityLabel,
  getIssueFrequencyLabel,
} from "~/lib/issues/status";
import { formatIssueId } from "~/lib/issues/utils";
import { exportIssuesSchema, type IssueExportScope } from "./export-schema";
import { resolveExportScopeInitials } from "./export-scope";

export type ExportIssuesResult = PublicActionResult<
  { csv: string; fileName: string },
  "NOT_FOUND" | "EMPTY"
>;

const CSV_HEADERS = [
  "Issue ID",
  "Machine",
  "Title",
  "Description",
  "Status",
  "Severity",
  "Priority",
  "Frequency",
  "Reporter",
  "Assigned To",
  "Created",
  "Updated",
  "Closed",
];

function formatDate(date: Date | null): string {
  if (!date) return "";
  return siteDayOf(date);
}

const exportIssuesPublic = createPublicAction({
  actionName: "exportIssues",
  schema: exportIssuesSchema,
  serverErrorMessage: "An error occurred while exporting issues.",
  handler: async (
    { query, machineInitials, scope },
    { user, accessLevel }
  ): Promise<ExportIssuesResult> => {
    const viewerId = user?.id ?? null;
    let filters: IssueFilters;
    // A Collection or Tag Issues tab's machines (issues-list §2.2, §5.4),
    // which the server resolves itself; no filter can widen them.
    let scopeInitials: string[] | undefined;
    if (machineInitials) {
      // Machine-page export: every issue on the machine, whatever its status
      // or presence.
      filters = { machine: [machineInitials], status: [], presence: [] };
    } else {
      // The list's own URL, parsed and validated exactly as the list does,
      // so the export is the list across every page.
      filters = await issueFiltersForExport(
        new URLSearchParams(query ?? ""),
        viewerId
      );
      if (scope) {
        const resolved = await resolveExportScopeInitials(scope);
        if (resolved === null) {
          return err("NOT_FOUND", "This list is not available.");
        }
        scopeInitials = resolved;
      }
    }

    const isAdmin = accessLevel === "admin"; // permissions-audit-allow: SQL row-level filtering, not a request gate

    const where = buildWhereConditions(filters, db, {
      isAdmin,
      scope: scopeInitials,
    });
    const orderBy = buildOrderBy(filters.sort, filters.dir);

    const issueRows = await db.query.issues.findMany({
      where: and(...where),
      orderBy,
      with: {
        machine: { columns: { name: true } },
        reportedByUser: { columns: { name: true } },
        invitedReporter: { columns: { name: true } },
        assignedToUser: { columns: { name: true } },
      },
    });

    if (issueRows.length === 0) {
      return err("EMPTY", "No issues match the current filters.");
    }

    // Build CSV rows. Mentions read as the mentioned person's current
    // name — one lookup for every exported description.
    const mentionNames = await loadMentionNames(
      issueRows.map((issue) => issue.description)
    );
    const rows = issueRows.map((issue) => {
      const reporterName =
        issue.reportedByUser?.name ??
        issue.invitedReporter?.name ??
        issue.reporterName ??
        "Anonymous";

      return [
        formatIssueId(issue.machineInitials, issue.issueNumber),
        issue.machine.name,
        issue.title,
        extractFirstParagraph(
          applyMentionNames(issue.description, mentionNames)
        ),
        getIssueStatusLabel(issue.status),
        getIssueSeverityLabel(issue.severity),
        getIssuePriorityLabel(issue.priority),
        getIssueFrequencyLabel(issue.frequency),
        reporterName,
        issue.assignedToUser?.name ?? "",
        formatDate(issue.createdAt),
        formatDate(issue.updatedAt),
        formatDate(issue.closedAt),
      ];
    });

    const csv = generateCsv(CSV_HEADERS, rows);
    const dateStr = siteDayOf(new Date());
    const fileName = machineInitials
      ? `pinpoint-${machineInitials.toUpperCase()}-issues-${dateStr}.csv`
      : `pinpoint-issues-${dateStr}.csv`;

    return ok({ csv, fileName });
  },
});

/**
 * Exports every issue matching the list's View Configuration across all
 * pages, within the Surface's scope (issues-list §5.4): all issues on
 * `/issues`, one machine's issues from its page, or a Collection or Tag
 * tab's issues.
 */
export async function exportIssuesAction(input: {
  query?: string;
  machineInitials?: string;
  scope?: IssueExportScope;
}): Promise<ExportIssuesResult> {
  return await exportIssuesPublic(input);
}
