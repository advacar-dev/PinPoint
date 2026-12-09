import "server-only";

import { toListSearchParams } from "~/lib/list-view/url-state";
import { loadMachineViewMatches } from "~/lib/machines/view/queries";
import type { MachineViewResult, MachineViewState } from "~/lib/types";
import { PRODUCTION_SITE_URL } from "~/lib/url";
import { hasFromFilters, parseStickerQuery } from "./query";
import type { StickerMachine } from "./run";

export interface StickerPrintData {
  /** The Machines list's own query, for Cancel (coin-door-stickers §4.2). */
  listQuery: string;
  /** From filters' query, when the person changed it on this page. */
  from: string | null;
  /** From filters' search and filters, validated as the list validates them. */
  fromState: MachineViewState;
  /** Filter options, as the Machines list offers them (§4.4). */
  options: Pick<
    MachineViewResult,
    "ownerOptions" | "tagOptions" | "collectionOptions"
  >;
  signedIn: boolean;
  /** From filters' machines, in name order; none without a filter (§4.7). */
  fromMachines: StickerMachine[];
  /** Every machine, in name order, for Added by hand (§4.9). */
  machines: StickerMachine[];
  /** From filters' unchecked machines that still match (§4.6). */
  unchecked: string[];
  /** Added by hand's machines that exist, in the order added. */
  added: string[];
  spares: boolean;
  showOwner: boolean;
  /** From filters' machines, still matching, whose owner line is unchecked. */
  noOwnerFrom: string[];
  /** Added by hand's machines whose owner line is unchecked. */
  noOwnerAdded: string[];
  /** Where every sticker's QR code points: production (§2.3). */
  scanSiteUrl: string;
}

const toSticker = ({
  initials,
  name,
  ownerName,
}: StickerMachine): StickerMachine => ({ initials, name, ownerName });

/**
 * Print stickers' data. From filters' machines come from the Machines
 * list's own pipeline (machine-views §2.1), so they are exactly the machines
 * the list shows for the same search and filters.
 */
export async function loadStickerPrint(
  searchParams: Record<string, string | string[] | undefined>
): Promise<StickerPrintData> {
  const query = parseStickerQuery(toListSearchParams(searchParams));
  const matches = await loadMachineViewMatches({
    scope: { kind: "all" },
    preset: "machines",
    searchParams: query.fromQuery,
  });
  const byId = new Map(matches.scope.map((machine) => [machine.id, machine]));
  const fromMachines = hasFromFilters(matches.state)
    ? matches.matchingIds.flatMap((id) => {
        const machine = byId.get(id);
        return machine ? [toSticker(machine)] : [];
      })
    : [];
  const matching = new Set(fromMachines.map((machine) => machine.initials));
  const existing = new Set(matches.scope.map((machine) => machine.initials));
  const added = query.added.filter((initials) => existing.has(initials));
  return {
    listQuery: query.listQuery,
    from: query.from,
    fromState: matches.state,
    options: {
      ownerOptions: matches.ownerOptions,
      tagOptions: matches.tagOptions,
      collectionOptions: matches.collectionOptions,
    },
    signedIn: matches.signedIn,
    fromMachines,
    machines: matches.scope.map(toSticker),
    unchecked: query.unchecked.filter((initials) => matching.has(initials)),
    added,
    spares: query.spares,
    showOwner: query.showOwner,
    noOwnerFrom: query.noOwnerFrom.filter((initials) => matching.has(initials)),
    noOwnerAdded: query.noOwnerAdded.filter((initials) =>
      added.includes(initials)
    ),
    scanSiteUrl: PRODUCTION_SITE_URL,
  };
}
