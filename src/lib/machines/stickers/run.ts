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
}

/** One position on a sheet. */
export interface Sticker {
  machine: StickerMachine;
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
}

export interface StickerRun {
  /** Every sheet's stickers, in print order; the last may be short. */
  sheets: Sticker[][];
  /** Stickers for the run's machines, spares not counted. */
  stickers: number;
  spares: number;
}

/**
 * From filters' checked machines, then Added by hand's, each list printing
 * a machine once however often it appears in it; a machine in both lists
 * prints once for each list (§3.6).
 */
export function stickerRunMachines(
  input: Pick<StickerRunInput, "fromFilters" | "unchecked" | "added">
): StickerMachine[] {
  const once = (machines: readonly StickerMachine[]): StickerMachine[] => {
    const seen = new Set<string>();
    return machines.filter((machine) => {
      if (seen.has(machine.initials)) return false;
      seen.add(machine.initials);
      return true;
    });
  };
  return [
    ...once(input.fromFilters).filter(
      (machine) => !input.unchecked.has(machine.initials)
    ),
    ...once(input.added),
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
  const machines = stickerRunMachines(input);
  const stickers: Sticker[] = machines.map((machine) => ({
    machine,
    spare: false,
  }));
  const empty =
    (STICKERS_PER_SHEET - (machines.length % STICKERS_PER_SHEET)) %
    STICKERS_PER_SHEET;
  const spares = input.spares && machines.length > 0 ? empty : 0;
  for (let index = 0; index < spares; index++) {
    const machine = machines[index % machines.length];
    if (machine) stickers.push({ machine, spare: true });
  }
  return {
    sheets: paginateStickers(stickers),
    stickers: machines.length,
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
