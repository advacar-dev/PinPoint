# Coin Door Stickers — Feature Spec

**Status: approved.**

**What this document is.** The requirements for coin door stickers: the small laminated QR stickers that open a machine's scan hub from its coin door, and the Print stickers page that prints them. No implementation detail — design records and code carry that. It describes the intended final state only; what the code does or used to do lives solely in the Known divergences table. Each requirement is numbered for citation. When code and spec disagree, either the code is wrong or this document gets amended — never silently neither.

**Related records.** [Printing canvas](https://claude.ai/artifact/HpdqAUrR9GDmcTQzA68yBH), page "Print page": boards "Print stickers", "Sticker face", "Sticker sheet", and the 430 px phone boards (settled 2026-12-08). `docs/feature-specs/machine-scan-hub.md` (the page the QR opens), `docs/feature-specs/apron-cards.md` (the machine's other on-cabinet QR), `docs/feature-specs/issues-list.md` §9 (Print issues, the print page this one follows), `docs/feature-specs/machine-views.md` (the Machines list and its filters). Beads PP-e0ra (stickers), PP-zfr7z (printing epic).

---

## 1. Concepts

- **Sticker** — a printed label fixed to a machine's coin door, laminated and cut by hand. One sticker renders one machine. Its QR code opens the machine's scan hub, so a player at the machine can post a score, report a problem, or read tips without finding the apron card.
- **Sticker sheet** — one US Letter sheet holding up to ten stickers, two across and five down.
- **Print run** — the stickers a print produces: one for each machine checked in From filters, one for each machine in Added by hand, then spares.
- **From filters** — the print run's list of machines chosen by filters, each of which can be left out individually.
- **Added by hand** — the print run's list of machines added one at a time.
- **Spare** — an extra sticker filling an empty position on the last sheet, so a lost or damaged sticker can be replaced without printing another sheet.
- **Owner line** — the line on a sticker crediting the machine's owner.

## 2. Sticker face

- **2.1** A sticker is 3.75 × 1.875 in, with a dark body, a green outline just inside its edge, and rounded corners.
- **2.2** The left of the sticker holds the QR code on a white square, with the APC logo at its center. The QR code remains readable with the logo in place.
- **2.3** The QR code encodes the machine's scan hub (machine-scan-hub §2.1) at the production address, with no scan source.
- **2.4** The right of the sticker holds, top to bottom: the PinPoint logo and name; three rows naming what the scan offers, posting a top score, reporting a problem, and getting tips and strategies, in that order; the machine's name; and the owner line.
- **2.5** Every sticker shows all three rows, whatever the machine currently offers.
- **2.6** The machine's name wraps to at most two lines, ending in "…" when it is longer.
- **2.7** The owner line reads "On loan from" and the owner's display name (CORE-SEC-007). A machine owned by the Organization account (users-list §1) reads "Part of the", the account's display name, and "collection" instead. A machine with no owner reads "On loan from a member of the" and the Organization account's display name, and has no owner line when there is no Organization account. With Show owner off (§4.11), no sticker has an owner line, and a person can leave the owner line off one machine's sticker (§4.18).

## 3. Sticker sheet

- **3.1** Stickers print at their exact size on US Letter paper, ten to a sheet, two across and five down.
- **3.2** Neighbouring stickers share one dark gutter, and the dark color runs past every sticker's edge, so a cut that misses the edge slightly leaves no white border. A thin line marks each sticker's edge for cutting.
- **3.3** Nothing on a sheet prints closer than 0.35 in to the paper's edge.
- **3.4** Each sheet ends with a caption naming the sheet's number in the print and asking for printing at 100%, and a 2 in calibration bar for checking the printed scale.
- **3.5** Sheets are full color; the dark body and gutters print as dark color, not as the paper's white.
- **3.6** The print run lists From filters' checked machines in name order, then Added by hand's machines in the order they were added. A machine in both lists prints once for each list.
- **3.7** Spares fill every empty position on the last sheet, repeating the print run's machines in its order, unless the person turns spares off (§4.11).

## 4. Print stickers page

- **4.1** Anyone, signed in or not, can open Print stickers from the Machines list's Print… (machine-views §6.7).
- **4.2** Print stickers is a page of its own with an options panel and a sheet preview, laid out like Print issues (issues-list §9.2, §9.19, §9.33). Cancel returns to the list as it was.
- **4.3** The options panel's Machines section holds two lists, From filters and then Added by hand.
- **4.4** From filters opens with the Machines list's search and filters as its own. Each can be changed in place, with the same control the list uses, or removed, and a person can add any Machines list filter (machine-views §3.12).
- **4.5** From filters lists every machine its filters match, each with a checkbox, checked when it first appears. An unchecked machine stays in the list and does not print.
- **4.6** A machine a person unchecks stays unchecked while it still matches the filters.
- **4.7** With every filter and the search removed, From filters lists no machines.
- **4.8** From filters shows how many of its machines will print out of how many it lists.
- **4.9** Added by hand offers adding any machine by name, one at a time. Each added machine can be removed, and Clear empties Added by hand without changing From filters.
- **4.10** Both lists show each machine's name, wrapping rather than truncating, its initials, and its owner line as it will print.
- **4.11** Options offers Fill empty positions with spares and Show owner, both on by default.
- **4.12** The page shows how many stickers, sheets, and spares will print. When no machine would print, it says so and Print is unavailable.
- **4.13** The preview shows the sheets one at a time. It offers zoom levels Fit, 25%, 50%, 75%, and 100%, where 100% is the sheet at its real size; Fit is the default. On phones the preview opens from a Preview action.
- **4.14** Print uses the browser's own print dialog; nothing is downloaded.
- **4.15** A signed-in person can save the Options as their sticker print defaults, which the page then opens with. Filters and machines are never saved.
- **4.16** The save action reads as saved while the Options match the person's defaults. For a person who is not signed in it is unavailable, and says that signing in enables it.
- **4.17** The page offers a reset that returns the Options to the person's defaults, or to the defaults in §4.11 for a person without any. It is unavailable while the Options already match.
- **4.18** Each list entry whose machine has an owner line has a checkbox for that line, checked when it first appears; unchecking it prints that sticker without an owner line. While Show owner is off, the lists show no owner lines.

---

## Known divergences (code vs spec)

| Requirement | Divergence                                       | Resolution |
| :---------- | :----------------------------------------------- | :--------- |
| §4.1        | Print stickers opens from the Machines list's ⋯. | PP-zfr7z.2 |

---

## Changelog

| Date | Change |
| :-- | :-- |
| 2026-12-30 | 4.1: Print stickers opens from the Machines list's Print…. |
| 2026-12-10 | A machine owned by the Organization account reads "Part of the … collection"; the no-owner line names the Organization account instead of a fixed "APC" and is left off when there is none (§2.7). |
| 2026-12-10 | A machine with no owner credits a member of the APC on its owner line (§2.7, §4.10). |
| 2026-12-09 | Approved. Added per-machine owner line checkboxes and owner lines in the machine lists (§2.7, §4.10, §4.18). |
| 2026-12-08 | Spec created from the Print stickers design settled on the printing canvas. |
