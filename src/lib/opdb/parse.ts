/**
 * Defensive parser from OPDB's export JSON into {@link OpdbMachine} rows.
 *
 * OPDB is a third party we do not control, so every field is narrowed rather
 * than trusted. A malformed entry is skipped, and a value outside OPDB's known
 * vocabulary becomes null — it then produces no tag instead of an unlabeled one.
 */
import { GUIDE_SOURCES, NO_GUIDE_LINKS, type OpdbGuideLinks } from "./guides";
import {
  OPDB_DISPLAY_TYPES,
  OPDB_MACHINE_TYPES,
  type OpdbDisplayType,
  type OpdbMachine,
  type OpdbMachineType,
  type OpdbPerson,
} from "./types";

/** OPDB's own pattern: group, then optional machine, then optional alias. */
const OPDB_ID_PATTERN = /^G[a-zA-Z0-9]+(?:-M[a-zA-Z0-9]+(?:-A[a-zA-Z0-9]+)?)?$/;

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function asString(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function asSafeInteger(v: unknown): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) ? v : null;
}

function asMachineType(v: unknown): OpdbMachineType | null {
  return OPDB_MACHINE_TYPES.find((t) => t === v) ?? null;
}

function asDisplayType(v: unknown): OpdbDisplayType | null {
  return OPDB_DISPLAY_TYPES.find((d) => d === v) ?? null;
}

function parsePerson(raw: unknown): OpdbPerson | null {
  const r = asRecord(raw);
  if (!r) return null;
  const personId = asSafeInteger(r["opdbPersonId"]);
  const name = asString(r["name"])?.trim();
  const role = asString(r["role"]);
  const index = asSafeInteger(r["index"]);
  if (personId === null || !name || role === null || index === null) {
    return null;
  }
  return { personId, name, role, index };
}

/** A link kept only when it is https and on the source's own host (spec rules-and-guides 2.8). */
function parseGuideUrl(raw: unknown, host: string): string | null {
  const value = asString(raw);
  if (value === null || !URL.canParse(value)) return null;
  const url = new URL(value);
  // Comparing origins leaves out sign-in details, which are refused separately.
  const allowed =
    url.origin === `https://${host}` && !url.username && !url.password;
  return allowed ? url.href : null;
}

/** The guide links one entry lists itself, whatever its level. */
function parseGuideLinks(entry: Record<string, unknown>): OpdbGuideLinks {
  const links = { ...NO_GUIDE_LINKS };
  for (const { key, exportField, host } of GUIDE_SOURCES) {
    links[key] = parseGuideUrl(entry[exportField], host);
  }
  return links;
}

/** `G…-M…-A…` → itself, then `G…-M…`, then `G…`. */
function opdbIdChain(opdbId: string): string[] {
  const parts = opdbId.split("-");
  return parts.map((_, i) => parts.slice(0, parts.length - i).join("-"));
}

/**
 * One export entry, or null when it is not a machine or alias entry PinPoint
 * can use. Group-only entries (`G…` with no machine part) are skipped: OPDB
 * leaves type, display, player count and credits blank on them. Guide links are
 * the entry's own only; {@link parseOpdbExport} adds the ones it inherits.
 */
export function parseOpdbEntry(raw: unknown): OpdbMachine | null {
  const r = asRecord(raw);
  if (!r) return null;
  const opdbId = asString(r["opdbId"]);
  const name = asString(r["name"]);
  if (opdbId === null || name === null || !OPDB_ID_PATTERN.test(opdbId)) {
    return null;
  }
  if (!opdbId.includes("-M")) return null;

  const playerCount = asSafeInteger(r["playerCount"]);
  const people = Array.isArray(r["people"])
    ? r["people"]
        .map(parsePerson)
        .filter((p): p is OpdbPerson => p !== null)
        .sort((a, b) => a.index - b.index)
    : [];
  return {
    opdbId,
    name,
    type: asMachineType(r["type"]),
    display: asDisplayType(r["display"]),
    playerCount: playerCount !== null && playerCount > 0 ? playerCount : null,
    people,
    ...parseGuideLinks(r),
  };
}

/**
 * The export is `{ entries: [...] }`. A payload without that array throws: it
 * is not an empty export, it is the wrong document, and the caller must keep
 * the copy it already has.
 *
 * Entries are unique by OPDB ID, the later one winning. A repeated ID would
 * otherwise fail the whole upsert, since one statement cannot update the same
 * row twice, and every daily refresh after it would fail the same way.
 *
 * OPDB lists a guide link on the game, the machine, or the alias, so each
 * machine takes the link nearest to it in that chain (spec rules-and-guides
 * 2.6). Game entries are read here because they are not stored.
 */
export function parseOpdbExport(raw: unknown): OpdbMachine[] {
  const entries = asRecord(raw)?.["entries"];
  if (!Array.isArray(entries)) {
    throw new Error("OPDB export payload missing entries array");
  }
  const byId = new Map<string, OpdbMachine>();
  const linksById = new Map<string, OpdbGuideLinks>();
  for (const entry of entries) {
    const r = asRecord(entry);
    const opdbId = asString(r?.["opdbId"]);
    if (r && opdbId !== null) linksById.set(opdbId, parseGuideLinks(r));
    const machine = parseOpdbEntry(entry);
    if (machine) byId.set(machine.opdbId, machine);
  }
  return [...byId.values()].map((machine) => {
    const resolved = { ...machine };
    const chain = opdbIdChain(machine.opdbId);
    for (const { key } of GUIDE_SOURCES) {
      resolved[key] =
        chain
          .map((id) => linksById.get(id)?.[key])
          .find((url) => url != null) ?? null;
    }
    return resolved;
  });
}

/**
 * The machine-level OPDB ID for an alias ID (`G…-M…-A…` → `G…-M…`), or the ID
 * unchanged when it has no alias part. Used to fall back from an alias the
 * export does not carry to the machine it is a variant of.
 */
export function machineLevelOpdbId(opdbId: string): string {
  const alias = opdbId.indexOf("-A");
  return alias === -1 ? opdbId : opdbId.slice(0, alias);
}
