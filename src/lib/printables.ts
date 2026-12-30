/**
 * Everything PinPoint prints from a page: its name, its order in a Print…
 * menu, and its address (design-bible §26.1; list-views §3.11, §3.12). A page
 * offers what it can print as `PrintItem`s, built here, and PageActions draws
 * the Print… button from them. A new thing to print is added here.
 */

/** What Print… reads, on a page and on a machine's Apron card tab. */
export const PRINT_ACTION_LABEL = "Print…";

/**
 * Each thing to print, in menu order: its name in Print…'s own menu, and in
 * full where Print… has folded into ⋯.
 */
const PRINTABLES = [
  { kind: "issues", name: "Issues", fullName: "Print issues" },
  { kind: "stickers", name: "Stickers", fullName: "Print stickers" },
  {
    kind: "settings-sheets",
    name: "Settings sheets",
    fullName: "Print settings sheets",
  },
  { kind: "apron-cards", name: "Apron cards", fullName: "Print apron cards" },
] as const;

type PrintableKind = (typeof PRINTABLES)[number]["kind"];

/** One thing a page can print, for this person. */
export interface PrintItem {
  kind: PrintableKind;
  href: string;
  /** Cards in the person's print queue (apron-cards §13.4). */
  queued?: number | undefined;
}

export interface NamedPrintItem extends PrintItem {
  name: string;
  fullName: string;
}

/** A page's things to print, named and in menu order. */
export function namePrintItems(items: readonly PrintItem[]): NamedPrintItem[] {
  return PRINTABLES.flatMap(({ kind, name, fullName }) =>
    items
      .filter((item) => item.kind === kind)
      .map((item) => ({ ...item, name, fullName }))
  );
}

function withQuery(path: string, query: string): string {
  return query ? `${path}?${query}` : path;
}

/** Print options for the issue list at `listPath`, as it is (issues-list §9.1, §9.2). */
export function printIssues(listPath: string, query: string): PrintItem {
  return { kind: "issues", href: withQuery(`${listPath}/print`, query) };
}

/** Print stickers with the Machines list's search and filters (coin-door-stickers §4.4). */
export function printStickers(query: string): PrintItem {
  return { kind: "stickers", href: withQuery("/m/stickers/print", query) };
}

/** Print settings sheets, with a print run already added when `query` names one. */
export function printSettingsSheets(query = ""): PrintItem {
  return {
    kind: "settings-sheets",
    href: withQuery("/m/settings-sheets", query),
  };
}

/** Print apron cards, with the member's print queue count (apron-cards §13.4). */
export function printApronCards(queued = 0): PrintItem {
  return { kind: "apron-cards", href: "/m/apron-cards", queued };
}

/** One saved apron card's print page (apron-cards §9.2). */
export function apronCardPrintHref(initials: string, cardId: string): string {
  return `/m/${encodeURIComponent(initials)}/apron/print?card=${cardId}`;
}
