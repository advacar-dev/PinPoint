/**
 * The guide sources PinPoint links to (spec rules-and-guides §1), in the order
 * their rows appear (spec 3.3). OPDB's export carries each link; `exportField`
 * is its name there and `key` its name in the stored copy.
 */
export const GUIDE_SOURCES = [
  {
    key: "pinballPrimerUrl",
    exportField: "pinballPrimerUrl",
    host: "pinballprimer.org",
    name: "Pinball Primer",
    detail: "Quick strategy",
  },
  {
    key: "pinballCardsUrl",
    exportField: "pinballCardsUrl",
    host: "pinballcards.net",
    name: "Pinball Cards",
    detail: "Instruction card",
  },
  {
    key: "bobsGuideUrl",
    exportField: "bobsGuideUrl",
    host: "rules.silverballmania.com",
    name: "Bob's Guide",
    detail: "Quick tips",
  },
  {
    key: "rulesheetUrl",
    exportField: "pinballRulesUrl",
    host: "pinballrulesheets.com",
    name: "Rulesheet",
    detail: "Full rules",
  },
] as const;

type GuideKey = (typeof GUIDE_SOURCES)[number]["key"];

/** One link per guide source, null where OPDB lists none. */
export type OpdbGuideLinks = Record<GuideKey, string | null>;

export const NO_GUIDE_LINKS: OpdbGuideLinks = {
  pinballPrimerUrl: null,
  pinballCardsUrl: null,
  bobsGuideUrl: null,
  rulesheetUrl: null,
};

/** One row of the guides card. */
export interface GuideLink {
  name: string;
  detail: string;
  href: string;
}

/** The guides card's rows: the sources that have a link, in display order. */
export function guideLinkRows(links: OpdbGuideLinks): GuideLink[] {
  return GUIDE_SOURCES.flatMap(({ key, name, detail }) => {
    const href = links[key];
    return href === null ? [] : [{ name, detail, href }];
  });
}
