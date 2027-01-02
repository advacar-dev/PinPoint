import "server-only";

import {
  NETWORK_ERROR_STATUS,
  safeFetch,
  withRetryAfter,
} from "~/lib/http/external";
import { log } from "~/lib/logger";
import { isVercelProduction } from "~/lib/runtime-env";
import {
  documentRows,
  parseDownloadUrl,
  parseFilePage,
  parseGameModels,
  type ListedDocument,
} from "./parse";
import type { RepairDocumentRow } from "./types";

/**
 * Kineticist's API (https://www.kineticist.com/docs/api, verified 2027-01-02).
 * A free key allows 60 requests a minute and 1,000 a day, counted across the
 * daily refresh and every document a viewer opens.
 */
const API_BASE = "https://www.kineticist.com/api/v1";

const USER_AGENT =
  "PinPoint/1.0 (Austin Pinball Collective issue tracker; +https://github.com/advacar-dev/PinPoint)";

const REFRESH_TIMEOUT_MS = 20_000;
/** A person is waiting in a blank tab, so give up sooner. */
const OPEN_TIMEOUT_MS = 10_000;

/** Most files one page can hold. */
const PAGE_SIZE = 100;

/**
 * Time between the starts of two refresh requests, just over a second to stay
 * under 60 a minute. Two requests a game puts about 140 games inside the cron
 * route's 300 seconds; the collection held about 105 in January 2027.
 */
export const REQUEST_INTERVAL_MS = 1_050;

/**
 * The API key, or null where Kineticist must not be called: anywhere but
 * production, and in production until the key is set.
 */
export function kineticistApiKey(): string | null {
  if (!isVercelProduction()) return null;
  const key = process.env["KINETICIST_API_KEY"]?.trim();
  if (!key) return null;
  return key;
}

async function request(
  path: string,
  apiKey: string,
  timeoutMs: number
): Promise<Response | "rate-limited"> {
  const result = await withRetryAfter(
    () =>
      safeFetch(
        `${API_BASE}${path}`,
        {
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${apiKey}`,
            "User-Agent": USER_AGENT,
          },
          cache: "no-store",
        },
        {
          timeoutMs,
          networkErrorLog: {
            fields: { action: "kineticist.request", path },
            message: "Kineticist request failed",
          },
        }
      ),
    (retryAfterSeconds) => {
      log.warn(
        { action: "kineticist.request", path, retryAfterSeconds },
        "Kineticist rate limit reached"
      );
    }
  );
  return result.rateLimited ? "rate-limited" : result.response;
}

/**
 * Every repair document Kineticist lists for the games these OPDB ids belong
 * to, one row per model it covers. One id per game is enough: Kineticist
 * resolves any of a game's OPDB ids to the game.
 *
 * Throws if any game can't be read in full, so the caller keeps its last list
 * rather than storing part of a new one (spec 2.4). A game Kineticist doesn't
 * have is a real answer, not a failure: it has no documents.
 */
export async function fetchRepairDocuments(
  apiKey: string,
  opdbIds: readonly string[]
): Promise<RepairDocumentRow[]> {
  let nextStart = 0;
  const get = async (path: string): Promise<unknown> => {
    // One more try for a dropped connection or a brief outage on their side.
    for (let attempt = 1; ; attempt++) {
      const wait = nextStart - Date.now();
      if (wait > 0) {
        await new Promise((resolve) => {
          setTimeout(resolve, wait);
        });
      }
      nextStart = Date.now() + REQUEST_INTERVAL_MS;
      const response = await request(path, apiKey, REFRESH_TIMEOUT_MS);
      if (response === "rate-limited") {
        throw new Error("Kineticist request failed: rate limit reached");
      }
      if (response.status === 404) return null;
      if (response.ok) return response.json();
      if (response.status < 500 || attempt === 2) {
        throw new Error(
          response.status === NETWORK_ERROR_STATUS
            ? "Kineticist request failed: network error or timeout"
            : `Kineticist request failed: HTTP ${String(response.status)}`
        );
      }
    }
  };

  const rows: RepairDocumentRow[] = [];
  for (const opdbId of opdbIds) {
    const game = `/games/${encodeURIComponent(opdbId)}`;
    const documents: ListedDocument[] = [];
    for (let offset = 0, hasMore = true; hasMore;) {
      const body = await get(
        `${game}/files?limit=${String(PAGE_SIZE)}&offset=${String(offset)}`
      );
      if (body === null) break;
      const page = parseFilePage(body);
      documents.push(...page.documents);
      offset += page.count;
      hasMore = page.hasMore && page.count > 0;
    }
    if (documents.length === 0) continue;
    const detail = await get(game);
    if (detail === null) continue;
    rows.push(...documentRows(documents, parseGameModels(detail)));
  }
  return rows;
}

export type DocumentLink =
  { ok: true; url: string } | { ok: false; reason: "limit" | "failed" };

/**
 * A link to one document's file, good for five minutes. Kineticist counts each
 * call as a download, so call it only when someone opens the document.
 */
export async function fetchDocumentLink(
  opdbId: string,
  fileId: string
): Promise<DocumentLink> {
  const apiKey = kineticistApiKey();
  if (apiKey === null) return { ok: false, reason: "failed" };
  const path = `/games/${encodeURIComponent(opdbId)}/files/${encodeURIComponent(fileId)}`;
  const response = await request(path, apiKey, OPEN_TIMEOUT_MS);
  if (response === "rate-limited") return { ok: false, reason: "limit" };
  const url = response.ok
    ? parseDownloadUrl(await response.json().catch(() => null))
    : null;
  if (url === null) {
    log.error(
      { action: "kineticist.download", path, status: response.status },
      "Kineticist gave no link for a repair document"
    );
    return { ok: false, reason: "failed" };
  }
  return { ok: true, url };
}
