/**
 * Parsers from Kineticist's API responses to the stored list's rows.
 *
 * Kineticist is a third party whose API is in early access, so every field is
 * narrowed rather than trusted. A malformed file is skipped. A response whose
 * overall shape is wrong throws instead, so a change on their side fails the
 * refresh and keeps the stored list rather than emptying it (spec 2.4).
 */
import {
  REPAIR_DOCUMENT_KINDS,
  type RepairDocument,
  type RepairDocumentRow,
} from "./types";

/** A document as a game's file list gives it, before it is matched to models. */
export interface ListedDocument extends RepairDocument {
  /** Kineticist's ids of the models it covers; empty means the whole game. */
  modelIds: string[];
}

/** One model of a game, and the OPDB id it is known by here. */
export interface GameModel {
  modelId: string;
  opdbId: string;
  /** A licensed remake that Kineticist also files under the original game. */
  isRemake: boolean;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v))
    : null;
}

function asText(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

/** One listed file, or null when PinPoint can't or must not list it. */
function parseFile(raw: unknown): ListedDocument | null {
  const file = asRecord(raw);
  if (!file) return null;
  const fileId = asText(file["id"]);
  const name = asText(file["name"]);
  const kind = REPAIR_DOCUMENT_KINDS.find((k) => k === file["file_type"]);
  const machines = file["machines"];
  // Without `machines` there is no telling which models it covers, and an
  // empty list means all of them, so a missing one is never read as empty.
  if (!fileId || !name || !kind || !Array.isArray(machines)) return null;
  const size = file["size_bytes"];
  return {
    fileId,
    name,
    kind,
    format: asText(file["format"])?.toLowerCase() ?? "",
    sizeBytes:
      typeof size === "number" && Number.isSafeInteger(size) && size >= 0
        ? size
        : null,
    modelIds: machines.flatMap((m) => asText(asRecord(m)?.["id"]) ?? []),
  };
}

/** One page of a game's files. */
export function parseFilePage(raw: unknown): {
  documents: ListedDocument[];
  /** Entries on the page, listed here or not; how far to move the offset. */
  count: number;
  hasMore: boolean;
} {
  const body = asRecord(raw);
  const files = body?.["data"];
  const hasMore = asRecord(body?.["pagination"])?.["has_more"];
  if (!Array.isArray(files) || typeof hasMore !== "boolean") {
    throw new Error("Kineticist file list was not in the expected form");
  }
  return {
    documents: files.flatMap((file) => parseFile(file) ?? []),
    count: files.length,
    hasMore,
  };
}

/** A game's models that have an OPDB id. */
export function parseGameModels(raw: unknown): GameModel[] {
  const editions = asRecord(asRecord(raw)?.["data"])?.["editions"];
  if (!Array.isArray(editions)) {
    throw new Error("Kineticist game was not in the expected form");
  }
  return editions.flatMap((entry) => {
    const edition = asRecord(entry);
    const modelId = asText(edition?.["id"]);
    const opdbId = asText(edition?.["opdb_id"]);
    return modelId && opdbId
      ? [{ modelId, opdbId, isRemake: Boolean(edition?.["remake_game_id"]) }]
      : [];
  });
}

/**
 * The rows for one game: each document once per model it covers. A document
 * Kineticist ties to no model applies to the whole game, so every model gets
 * it, except a licensed remake, which is a different maker's machine.
 */
export function documentRows(
  documents: readonly ListedDocument[],
  models: readonly GameModel[]
): RepairDocumentRow[] {
  return documents.flatMap(({ modelIds, ...document }) =>
    models
      .filter((model) =>
        modelIds.length === 0
          ? !model.isRemake
          : modelIds.includes(model.modelId)
      )
      .map((model) => ({ ...document, opdbId: model.opdbId }))
  );
}

/** The signed link in a download response, or null if it isn't an https link. */
export function parseDownloadUrl(raw: unknown): string | null {
  const url = asText(asRecord(asRecord(raw)?.["data"])?.["download_url"]);
  if (!url || !URL.canParse(url)) return null;
  return new URL(url).protocol === "https:" ? url : null;
}
