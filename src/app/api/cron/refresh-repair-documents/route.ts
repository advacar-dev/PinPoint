import type { NextResponse } from "next/server";
import { runCron } from "~/lib/cron/run-cron";
import { log } from "~/lib/logger";
import { kineticistApiKey } from "~/lib/repair-documents/kineticist";
import { refreshRepairDocuments } from "~/lib/repair-documents/records";
import { db } from "~/server/db";

/**
 * Daily refresh of the stored list of repair documents (spec repair-documents
 * 2.2) from Kineticist's API. CRON_SECRET-gated like the other cron routes. A
 * failure keeps the previous list (spec 2.4). Does nothing outside production
 * or without `KINETICIST_API_KEY`.
 */

export const dynamic = "force-dynamic";
// About two paced requests a game; see REQUEST_INTERVAL_MS.
export const maxDuration = 300;

export async function GET(request: Request): Promise<NextResponse> {
  return runCron(request, "repair-documents.refresh", async () => {
    const apiKey = kineticistApiKey();
    if (apiKey === null) {
      log.warn(
        { action: "repair-documents.refresh" },
        "Repair documents not refreshed: no Kineticist key here"
      );
      return { ok: true, skipped: true };
    }
    const count = await refreshRepairDocuments(db, apiKey);
    log.info(
      { count, action: "repair-documents.refresh" },
      "Repair documents refreshed"
    );
    return { ok: true, count };
  });
}
