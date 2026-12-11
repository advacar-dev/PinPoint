import "server-only";

import { eq } from "drizzle-orm";
import { getViewer } from "~/lib/auth/viewer";
import { toListSearchParams } from "~/lib/list-view/url-state";
import {
  loadMachineViewMatches,
  type MachineViewIdentity,
} from "~/lib/machines/view/queries";
import type { MachineViewResult, MachineViewState } from "~/lib/types";
import { PRODUCTION_SITE_URL } from "~/lib/url";
import { getOrganizationAccount } from "~/lib/users/organization-account";
import { db } from "~/server/db";
import { assertRowOwnership } from "~/server/db/response-integrity";
import { userProfiles } from "~/server/db/schema";
import {
  parseStickerOptions,
  STICKER_DEFAULTS,
  type StickerOptions,
} from "./defaults";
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
  /** The Options the page opens with (§4.11, §4.15). */
  spares: boolean;
  showOwner: boolean;
  /** The Organization account's display name, or null for none (§2.7). */
  organizationName: string | null;
  /** The person's saved Options, or null when they have none (§4.15). */
  saved: StickerOptions | null;
  /** From filters' machines, still matching, whose owner line is unchecked. */
  noOwnerFrom: string[];
  /** Added by hand's machines whose owner line is unchecked. */
  noOwnerAdded: string[];
  /** Where every sticker's QR code points: production (§2.3). */
  scanSiteUrl: string;
}

/** The person's saved sticker Options, read leniently (§4.15). */
async function loadSavedStickerOptions(
  userId: string
): Promise<StickerOptions | null> {
  const profile = await db.query.userProfiles.findFirst({
    where: eq(userProfiles.id, userId),
    columns: { id: true, printStickerDefaults: true },
  });
  assertRowOwnership("stickers.loadSavedStickerOptions", profile, {
    id: userId,
  });
  return profile?.printStickerDefaults == null
    ? null
    : parseStickerOptions(profile.printStickerDefaults);
}

/**
 * Print stickers' data. From filters' machines come from the Machines
 * list's own pipeline (machine-views §2.1), so they are exactly the machines
 * the list shows for the same search and filters.
 */
export async function loadStickerPrint(
  searchParams: Record<string, string | string[] | undefined>
): Promise<StickerPrintData> {
  const query = parseStickerQuery(toListSearchParams(searchParams));
  const viewer = await getViewer();
  const [matches, saved, organization] = await Promise.all([
    loadMachineViewMatches({
      scope: { kind: "all" },
      preset: "machines",
      searchParams: query.fromQuery,
    }),
    viewer.userId === undefined
      ? Promise.resolve(null)
      : loadSavedStickerOptions(viewer.userId),
    getOrganizationAccount(),
  ]);
  const toSticker = ({
    initials,
    name,
    ownerId,
    ownerName,
  }: MachineViewIdentity): StickerMachine => ({
    initials,
    name,
    ownerName,
    ownedByOrganization: ownerId !== null && ownerId === organization?.id,
  });
  const base = saved ?? STICKER_DEFAULTS;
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
    spares: query.spares ?? base.spares,
    showOwner: query.showOwner ?? base.showOwner,
    organizationName: organization?.name ?? null,
    saved,
    noOwnerFrom: query.noOwnerFrom.filter((initials) => matching.has(initials)),
    noOwnerAdded: query.noOwnerAdded.filter((initials) =>
      added.includes(initials)
    ),
    scanSiteUrl: PRODUCTION_SITE_URL,
  };
}
