/**
 * The coin door sticker print run (coin-door-stickers §3.6, §3.7): which
 * stickers print, in what order, and how they fill Letter sheets of ten.
 * Pure, so the page, its preview, and its counts agree.
 */

/** Two across and five down (§3.1). */
export const STICKERS_PER_SHEET = 10;

/** A machine as its sticker names it (§2.4, §2.7). */
export interface StickerMachine {
  initials: string;
  name: string;
  /** The owner's display name, or null when the machine has none. */
  ownerName: string | null;
  /** The owner is the Organization account (users-list §1). */
  ownedByOrganization: boolean;
}

/**
 * The owner line a sticker prints (§2.7), or null when it has none:
 * - a machine the Organization account owns: "Part of the APC collection";
 * - any other owner: "On loan from Sarah K.";
 * - no owner: "On loan from a member of the APC", naming the Organization
 *   account, and no line at all when there is no Organization account.
 */
export function stickerOwnerLine(
  machine: Pick<StickerMachine, "ownerName" | "ownedByOrganization">,
  organizationName: string | null
): string | null {
  if (machine.ownerName !== null) {
    return machine.ownedByOrganization
      ? `Part of the ${machine.ownerName} collection`
      : `On loan from ${machine.ownerName}`;
  }
  return organizationName === null
    ? null
    : `On loan from a member of the ${organizationName}`;
}

/** One position on a sheet. */
export interface Sticker {
  machine: StickerMachine;
  /** The owner line it prints, or null for none. */
  ownerLine: string | null;
  /** Fills an empty position on the last sheet (§3.7). */
  spare: boolean;
}

export interface StickerRunInput {
  /** From filters' machines, in name order, as the Machines list sorts them. */
  fromFilters: readonly StickerMachine[];
  /** Initials of From filters' machines left unchecked (§4.5). */
  unchecked: ReadonlySet<string>;
  /** Added by hand's machines, in the order they were added (§4.9). */
  added: readonly StickerMachine[];
  /** Fill empty positions with spares (§4.11). */
  spares: boolean;
  /** Show owner (§4.11): off, no sticker has an owner line. */
  showOwner: boolean;
  /** The Organization account's display name, or null for none (§2.7). */
  organizationName: string | null;
  /** From filters' machines whose owner line is unchecked. */
  noOwnerFrom: ReadonlySet<string>;
  /** Added by hand's machines whose owner line is unchecked. */
  noOwnerAdded: ReadonlySet<string>;
}

export interface StickerRun {
  /** Every sheet's stickers, in print order; the last may be short. */
  sheets: Sticker[][];
  /** Stickers for the run's machines, spares not counted. */
  stickers: number;
  spares: number;
}

function once(machines: readonly StickerMachine[]): StickerMachine[] {
  const seen = new Set<string>();
  return machines.filter((machine) => {
    if (seen.has(machine.initials)) return false;
    seen.add(machine.initials);
    return true;
  });
}

/**
 * The run's stickers, spares aside: From filters' checked machines, then
 * Added by hand's, each list printing a machine once however often it
 * appears in it; a machine in both lists prints once for each list (§3.6).
 * Each list entry keeps its own owner line choice.
 */
export function stickerRunStickers(
  input: Omit<StickerRunInput, "spares">
): Sticker[] {
  const sticker = (
    machine: StickerMachine,
    noOwner: ReadonlySet<string>
  ): Sticker => ({
    machine,
    ownerLine:
      input.showOwner && !noOwner.has(machine.initials)
        ? stickerOwnerLine(machine, input.organizationName)
        : null,
    spare: false,
  });
  return [
    ...once(input.fromFilters)
      .filter((machine) => !input.unchecked.has(machine.initials))
      .map((machine) => sticker(machine, input.noOwnerFrom)),
    ...once(input.added).map((machine) => sticker(machine, input.noOwnerAdded)),
  ];
}

/** Stickers into sheets of ten, in order (§3.1). */
export function paginateStickers(stickers: readonly Sticker[]): Sticker[][] {
  const sheets: Sticker[][] = [];
  for (let start = 0; start < stickers.length; start += STICKERS_PER_SHEET) {
    sheets.push(stickers.slice(start, start + STICKERS_PER_SHEET));
  }
  return sheets;
}

/**
 * The print run: the machines' stickers, then, unless spares are off,
 * spares repeating the run in its order until the last sheet is full (§3.7).
 */
export function buildStickerRun(input: StickerRunInput): StickerRun {
  const run = stickerRunStickers(input);
  const empty =
    (STICKERS_PER_SHEET - (run.length % STICKERS_PER_SHEET)) %
    STICKERS_PER_SHEET;
  const spares = input.spares && run.length > 0 ? empty : 0;
  const stickers = [...run];
  for (let index = 0; index < spares; index++) {
    const sticker = run[index % run.length];
    if (sticker) stickers.push({ ...sticker, spare: true });
  }
  return {
    sheets: paginateStickers(stickers),
    stickers: run.length,
    spares,
  };
}

function plural(count: number, one: string, other: string): string {
  return `${count} ${count === 1 ? one : other}`;
}

/** What the page says will print (§4.12): "5 stickers · 1 sheet · 5 spares". */
export function stickerRunCountLine(run: StickerRun): string {
  if (run.stickers === 0) return "No machines to print";
  return [
    plural(run.stickers, "sticker", "stickers"),
    plural(run.sheets.length, "sheet", "sheets"),
    plural(run.spares, "spare", "spares"),
  ].join(" · ");
}
