/**
 * Print stickers' address (coin-door-stickers §4). It opens with the
 * Machines list's own query, which Cancel returns to unchanged (§4.2), and
 * adds the page's own choices beside it:
 *
 * - `from`: From filters' Machine View query, once the person changes it
 *   (§4.4); until then From filters are the list's.
 * - `skip`: From filters' machines left unchecked (§4.5).
 * - `add`: Added by hand, in the order added (§4.9).
 * - `noOwner`, `noOwnerAdd`: From filters' and Added by hand's machines
 *   whose owner line is unchecked, each list on its own.
 * - `spares`, `ownerLine` (`on` or `off`): an Option set apart from the
 *   person's defaults (§4.11, §4.15); absent, it is their default.
 */

import type { MachineViewState } from "~/lib/types";
import type { StickerOptions } from "./defaults";

const FROM = "from";
const SKIP = "skip";
const ADD = "add";
const SPARES = "spares";
const OWNER_LINE = "ownerLine";
const NO_OWNER_FROM = "noOwner";
const NO_OWNER_ADDED = "noOwnerAdd";
const ON = "on";
const OFF = "off";

const STICKER_PARAMS: readonly string[] = [
  FROM,
  SKIP,
  ADD,
  SPARES,
  OWNER_LINE,
  NO_OWNER_FROM,
  NO_OWNER_ADDED,
];

/** List parameters From filters never use: it lists every match by name. */
const IGNORED_LIST_PARAMS = ["sort", "dir", "page", "pageSize", "view"];

const INITIALS = /^[A-Z0-9]{2,6}$/;

export interface StickerQuery {
  /** The Machines list's own query, for Cancel (§4.2). */
  listQuery: string;
  /** From filters' own query, once changed on this page; else null. */
  from: string | null;
  /** From filters' Machine View query, sort and paging left out (§4.4). */
  fromQuery: URLSearchParams;
  /** Initials of From filters' machines left unchecked. */
  unchecked: string[];
  /** Initials added by hand, in the order added. */
  added: string[];
  /** Each Option the address sets, or null to use the person's default. */
  spares: boolean | null;
  showOwner: boolean | null;
  /** From filters' machines whose owner line is unchecked. */
  noOwnerFrom: string[];
  /** Added by hand's machines whose owner line is unchecked. */
  noOwnerAdded: string[];
}

function option(value: string | null): boolean | null {
  if (value === ON) return true;
  if (value === OFF) return false;
  return null;
}

/** Machine initials from a comma list, each once, in order. */
function initialsList(value: string | null): string[] {
  const seen = new Set<string>();
  for (const item of value?.split(",") ?? []) {
    const initials = item.trim();
    if (INITIALS.test(initials)) seen.add(initials);
  }
  return [...seen];
}

export function parseStickerQuery(params: URLSearchParams): StickerQuery {
  const list = new URLSearchParams(params);
  for (const name of STICKER_PARAMS) list.delete(name);
  const from = params.get(FROM);
  const fromQuery = new URLSearchParams(from ?? list);
  for (const name of IGNORED_LIST_PARAMS) fromQuery.delete(name);
  return {
    listQuery: list.toString(),
    from,
    fromQuery,
    unchecked: initialsList(params.get(SKIP)),
    added: initialsList(params.get(ADD)),
    spares: option(params.get(SPARES)),
    showOwner: option(params.get(OWNER_LINE)),
    noOwnerFrom: initialsList(params.get(NO_OWNER_FROM)),
    noOwnerAdded: initialsList(params.get(NO_OWNER_ADDED)),
  };
}

export interface StickerPageState {
  listQuery: string;
  /** From filters' query once changed on this page, else null. */
  from: string | null;
  unchecked: readonly string[];
  added: readonly string[];
  spares: boolean;
  showOwner: boolean;
  noOwnerFrom: readonly string[];
  noOwnerAdded: readonly string[];
}

/**
 * The page's address for its current choices, the list's query first. An
 * Option goes in only where it differs from `defaults`, the Options the
 * page opens with when the address leaves them out.
 */
export function stickerPageQuery(
  state: StickerPageState,
  defaults: StickerOptions
): string {
  const query = new URLSearchParams(state.listQuery);
  if (state.from !== null) query.set(FROM, state.from);
  if (state.unchecked.length > 0) query.set(SKIP, state.unchecked.join(","));
  if (state.added.length > 0) query.set(ADD, state.added.join(","));
  if (state.spares !== defaults.spares) {
    query.set(SPARES, state.spares ? ON : OFF);
  }
  if (state.showOwner !== defaults.showOwner) {
    query.set(OWNER_LINE, state.showOwner ? ON : OFF);
  }
  if (state.noOwnerFrom.length > 0) {
    query.set(NO_OWNER_FROM, state.noOwnerFrom.join(","));
  }
  if (state.noOwnerAdded.length > 0) {
    query.set(NO_OWNER_ADDED, state.noOwnerAdded.join(","));
  }
  return query.toString();
}

/**
 * Whether From filters has a search or a filter. With neither, it lists no
 * machines (§4.7), rather than every machine.
 */
export function hasFromFilters(state: MachineViewState): boolean {
  return (
    state.q.trim().length > 0 ||
    state.presence !== "all" ||
    state.status.length > 0 ||
    state.severity.length > 0 ||
    state.owner.length > 0 ||
    state.tag.length > 0 ||
    state.collection.length > 0
  );
}
