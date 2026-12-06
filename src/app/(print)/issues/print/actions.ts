"use server";

import { eq } from "drizzle-orm";
import {
  createProtectedAction,
  type ProtectedActionResult,
} from "~/lib/actions";
import {
  canonical,
  parsePrintSettings,
  printSettingsSchema,
  type PrintSettings,
} from "~/lib/issues/print/settings";
import { err, ok } from "~/lib/result";
import { db } from "~/server/db";
import { userProfiles } from "~/server/db/schema";

export type SavePrintIssueDefaultsResult = ProtectedActionResult<null>;

const savePrintIssueDefaultsProtected = createProtectedAction({
  actionName: "savePrintIssueDefaultsAction",
  schema: printSettingsSchema,
  permission: "issues.print.defaults",
  handler: async (input, { user }) => {
    const settings = parsePrintSettings(input);
    if (settings === null) {
      return err("VALIDATION", "Those print settings are not valid.");
    }
    const [updated] = await db
      .update(userProfiles)
      .set({ printIssueDefaults: canonical(settings), updatedAt: new Date() })
      .where(eq(userProfiles.id, user.id))
      .returning({ id: userProfiles.id });
    if (!updated) {
      return err(
        "SERVER",
        "Your print defaults could not be saved. Try again."
      );
    }
    return ok(null);
  },
});

/**
 * Saves Print options' settings as the person's print defaults (issues-list
 * 9.16): print filters, Order, and Include, never the list's own filters.
 */
export async function savePrintIssueDefaultsAction(
  settings: PrintSettings
): Promise<SavePrintIssueDefaultsResult> {
  return await savePrintIssueDefaultsProtected(settings);
}
