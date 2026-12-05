"use server";

import { z } from "zod";
import {
  createProtectedAction,
  type ProtectedActionResult,
} from "~/lib/actions";
import { generateCsv } from "~/lib/export/csv";
import { err, ok } from "~/lib/result";
import { siteDayOf } from "~/lib/time-zone";
import { ACCESS_LEVEL_LABELS } from "~/lib/permissions/matrix";
import { loadUsersForExport } from "~/lib/users/view/queries";

export type ExportUsersResult = ProtectedActionResult<
  { csv: string; fileName: string },
  "EMPTY"
>;

const CSV_HEADERS = [
  "First name",
  "Last name",
  "Email",
  "Role",
  "Status",
  "Machines",
  "Last seen",
  "Joined",
];

function day(date: Date | null): string {
  return date ? siteDayOf(date) : "";
}

const exportUsersProtected = createProtectedAction({
  actionName: "exportUsersAction",
  schema: z.object({ query: z.string().max(2000) }),
  permission: "admin.access",
  serverErrorMessage: "An error occurred while exporting users.",
  handler: async ({ query }) => {
    const people = await loadUsersForExport(new URLSearchParams(query));
    if (people.length === 0) {
      return err("EMPTY", "No users match the current filters.");
    }
    const rows = people.map((person) => [
      person.firstName,
      person.lastName,
      person.email,
      ACCESS_LEVEL_LABELS[person.role],
      person.status === "active" ? "Active" : "Invited",
      String(person.machineCount),
      day(person.lastSignInAt),
      day(person.joinedAt),
    ]);
    return ok({
      csv: generateCsv(CSV_HEADERS, rows),
      fileName: `pinpoint-users-${siteDayOf(new Date())}.csv`,
    });
  },
});

/**
 * Exports every person matching the list's View Configuration across all
 * pages (users-list §6.6). Admin only: the file carries emails
 * (CORE-SEC-007).
 */
export async function exportUsersAction(input: {
  query: string;
}): Promise<ExportUsersResult> {
  return await exportUsersProtected(input);
}
