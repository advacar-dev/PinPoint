import "server-only";

import { checkDocumentOpenLimit, getClientIp } from "~/lib/rate-limit";
import {
  fetchDocumentLink,
  type DocumentLink,
} from "~/lib/repair-documents/kineticist";
import { findRepairDocumentModel } from "~/lib/repair-documents/records";
import { db } from "~/server/db";

/**
 * A short-lived link to one of a machine's repair documents, or why there
 * isn't one. Both checks come before the call to Kineticist, which spends a
 * request every viewer shares.
 */
export async function openDocument(
  initials: string,
  fileId: string,
  requestHeaders: Headers
): Promise<DocumentLink> {
  const opdbId = await findRepairDocumentModel(db, initials, fileId);
  if (opdbId === null) return { ok: false, reason: "failed" };
  const limit = await checkDocumentOpenLimit(await getClientIp(requestHeaders));
  if (!limit.success) return { ok: false, reason: "limit" };
  return fetchDocumentLink(opdbId, fileId);
}
