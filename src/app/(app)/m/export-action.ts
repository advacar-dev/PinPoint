"use server";

import { createPublicAction, type PublicActionResult } from "~/lib/actions";
import { siteDayOf } from "~/lib/time-zone";
import { db } from "~/server/db";
import { ok, err } from "~/lib/result";
import { generateCsv } from "~/lib/export/csv";
import { loadMachineExportRows } from "~/lib/machines/view/queries";
import {
  MACHINE_EXPORT_HEADERS,
  machineExportCsvRows,
} from "~/lib/machines/view/export";
import { exportMachinesSchema, type MachineExportScope } from "./export-schema";
import { resolveMachineExportScope } from "./export-scope";

export type ExportMachinesResult = PublicActionResult<
  { csv: string; fileName: string },
  "NOT_FOUND" | "EMPTY"
>;

const exportMachinesPublic = createPublicAction({
  actionName: "exportMachines",
  schema: exportMachinesSchema,
  serverErrorMessage: "An error occurred while exporting machines.",
  handler: async (
    { query, scope },
    { user }
  ): Promise<ExportMachinesResult> => {
    const resolved = await resolveMachineExportScope(scope);
    if (resolved === null) {
      return err("NOT_FOUND", "This list is not available.");
    }

    // The list's own URL, parsed and validated exactly as the list does,
    // so the export is the list across every page.
    const rows = await loadMachineExportRows(db, {
      scope: resolved.scope,
      preset: resolved.preset,
      searchParams: new URLSearchParams(query ?? ""),
      viewerId: user?.id ?? null,
    });

    if (rows.length === 0) {
      return err("EMPTY", "No machines match the current filters.");
    }

    const csv = generateCsv(MACHINE_EXPORT_HEADERS, machineExportCsvRows(rows));
    const fileName = `pinpoint-machines-${siteDayOf(new Date())}.csv`;
    return ok({ csv, fileName });
  },
});

/**
 * Exports every machine matching the list's View Configuration across all
 * pages, within the Surface's scope, in the list's sort order
 * (machine-views §3.15–§3.17), with the same columns whatever fields the list
 * displays: all machines on `/m`, or a Collection or Tag
 * tab's machines.
 */
export async function exportMachinesAction(input: {
  query?: string;
  scope: MachineExportScope;
}): Promise<ExportMachinesResult> {
  return await exportMachinesPublic(input);
}
