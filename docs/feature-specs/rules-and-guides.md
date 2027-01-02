# Rules & Guides — Feature Spec

**Status: draft.**

**What this document is.** The requirements for linking a machine to rules guides on other sites, from its Info tab and scan hub. No implementation detail — design records and code carry that. It describes the intended final state only; what the code does or used to do lives solely in the Known divergences table. Each requirement is numbered for citation. When code and spec disagree, either the code is wrong or this document gets amended — never silently neither.

**Related records.** Figma https://www.figma.com/design/13NFFDmD3OhTlwfb1FGXX2, pages "Info tab · Rules & guides" and "Scan hub · Rules & guides" (approved 2027-01-01). `docs/feature-specs/machine-scan-hub.md` (§3.9, the card on the hub), `docs/feature-specs/pintips.md` (the tip card this card follows), `docs/feature-specs/pinbrain.md` (§2.2, the button after this card). GitHub Issue #2922.

---

## 1. Concepts

- **Guide source** — one of the four sites PinPoint links to: Pinball Primer, Pinball Cards, Bob's Guide, and Pinball Rulesheets. Each site owns its content; PinPoint only links to it.
- **Guide link** — the address of one guide source's page about one game.
- **OPDB catalog** — the public pinball machine database PinPoint takes guide links from. It lists a guide link on a game (the title, such as Godzilla), on one of its models, or on both.
- **Stored copy** — PinPoint's own copy of the guide links. Pages read only the stored copy.
- **Guides card** — the card that lists a machine's guide links.

## 2. Data

- **2.1** PinPoint takes guide links from the export file OPDB publishes, and from nowhere else. (Verified 2027-01-01: the export carries links for all four guide sources. This may change.)
- **2.2** PinPoint refreshes the stored copy once a day.
- **2.3** A refresh makes the stored copy match the export: a link removed from OPDB disappears from PinPoint at the next refresh.
- **2.4** A refresh whose download fails, or whose file is empty or unreadable, leaves the stored copy unchanged.
- **2.5** Rendering a page never contacts OPDB or a guide source.
- **2.6** A machine has the guide links listed on its own model and on its model's game. When both list a link for the same guide source, the model's link is used.
- **2.7** A machine whose model has no OPDB id has no guide links.
- **2.8** PinPoint keeps a guide link only when it is a secure (https) address on that guide source's own site. (Verified 2027-01-02: every guide link in the export is. This may change.)

## 3. Guides card

- **3.1** The guides card is titled Rules & guides and shows one row per guide source the machine has a link for.
- **3.2** Each row names the guide and says in a few words what kind of guide it is. Pinball Rulesheets' row is named Rulesheet.
- **3.3** The rows appear in the order Pinball Primer, Pinball Cards, Bob's Guide, Rulesheet.
- **3.4** A row opens its guide in a new tab.
- **3.5** A guide source without a link for the machine has no row.
- **3.6** When the machine has no guide links, the guides card is not rendered, on the Info tab and on the scan hub alike. No empty state takes its place.
- **3.7** The guides card is shown to every viewer, signed in or not.
- **3.8** PinPoint offers no way to add, edit, or hide a guide link. Corrections happen on OPDB.
- **3.9** On mobile and on the scan hub, each row's touch target is at least 44px tall.

## 4. Placement

- **4.1** On the machine's Info tab, the guides card sits in the reference rail directly after the tip card, or where the tip card would be when the machine has no tips.
- **4.2** On the scan hub, the guides card sits directly before the Open issues card (scan hub spec §3.9).

## Known divergences

| Requirement | Divergence | Resolution |
| :-- | :-- | :-- |
| §2–§4 | Not built: PinPoint stores no guide links and shows no guides card. | #2922 |

## Changelog

| Date | Change |
| :-- | :-- |
| 2027-01-01 | Initial draft: four guide sources from the OPDB catalog, daily stored copy, guides card hidden when empty, placement on the Info tab and scan hub. |
