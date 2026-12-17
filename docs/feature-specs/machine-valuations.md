# Machine Valuations — Feature Spec

**Status: draft.**

**What this document is.** The requirements for machine valuations: an estimated replacement value for each machine, built from a base value (Pinside's market estimate, or a value a person sets) plus hand-entered adjustments, and a report that totals them for the collective's insurance. It describes the intended final state only; what the code does or used to do lives solely in the Known divergences table. Each requirement is numbered for citation. When code and spec disagree, either the code is wrong or this document gets amended — never silently neither.

**Related records.** Bead PP-nlgs3 (design decisions and the live API findings). Design canvas "Machine valuations" (report, valuation card in its normal, expired and set-by-hand states, and the Pinside section of Admin Integrations), which owns the exact copy. `docs/feature-specs/admin-integrations.md` (the page that hosts the Pinside section), `docs/feature-specs/list-views.md` (the shared List View the report is built on).

---

## 1. Concepts

- **Pinside link** — which Pinside machine entry a machine is, if any: one entry per machine, chosen by a person. The link is an identifier, not Pinside data, and is kept until a person changes or removes it.
- **Pinside value** — what Pinside reported for a linked machine on one read: its estimate (the median asking price of its Pinside listings), how many listings that rests on, and the period they cover, the past year or, when chosen, the past two years (§3.11). It belongs to Pinside and is kept at most 7 days (§3.5).
- **Base value** — the machine's value before adjustments. Its source is either **Pinside**, when it is the machine's current Pinside value, or **Set by hand**, when it is a dollar amount a person entered with a note on how they reached it (§4). A set-by-hand base value belongs to PinPoint and never expires.
- **Adjustment** — a signed dollar amount with a reason, recording something that moves this machine's value away from the market (a topper, playfield wear, missing parts). A machine has any number of adjustments. An amount of $0 is allowed, so a reason can be recorded without changing the value.
- **Estimated value** — the base value plus the sum of the machine's adjustments. A machine with no base value has no estimated value, whatever its adjustments.
- **Review interval** — how often a person should look at a machine's valuation again: every 3, 6 or 12 months. A machine not reviewed within its interval is **Due for review** (§4.7).

A Pinside value is **fresh** for 1 day after it was read and **stale** after that, until it is cleared at 7 days (§3.5).

A machine's **valuation state** is one of:

- **Valued** — it has a base value, so it has an estimated value.
- **Reading** — PinPoint is reading its Pinside value. Nothing that depends on that value is shown until the read ends (§6.3, §7.10).
- **Missing** — its base value comes from Pinside and it is linked, but it has no current Pinside value: it has never been read, or its reads failed until the value passed 7 days.
- **Unlinked** — its base value comes from Pinside, but it has no Pinside link.

A machine can be **excluded from totals**: a setting saved on the machine that leaves it out of the report's totals while it stays listed (§6.6, §7.9). Any other narrowing of the totals is done with the report's filters.

## 2. Linking a machine to Pinside

- **2.1** A person links a machine by searching Pinside's machine list and choosing one entry. PinPoint never links a machine on its own.
- **2.2** The search starts pre-filled from the machine's name. Each result shows its title, manufacturer and year, so editions of the same game (Pro, Premium, LE) are told apart before one is chosen.
- **2.3** PinPoint offers one entry first as a suggestion, linked only when the person confirms it: the entry whose IPDB number matches the machine's, or, when either side has no IPDB number (new games often have none), the entry whose name, edition, manufacturer and year match the machine's Pinball Map title.
- **2.4** Changing or removing a machine's link clears its Pinside value at once. Adjustments are kept.
- **2.5** Linking a machine whose base value is set by hand leaves its source unchanged; switching it to Pinside is a separate choice (§4.3).

## 3. Pinside values

- **3.1** PinPoint reads a machine's Pinside value only when a page needs it: a report row on screen whose base value comes from Pinside, the machine's valuation card, or the totals when a person asks for them (§7.7). It never reads on a schedule, or for machines nobody is looking at.
- **3.2** Opening the report reads the stale and missing Pinside values of the machines on the current page whose base value comes from Pinside, and no others. Changing the page or the filters reads the newly shown machines the same way. Opening a valuation card reads that machine's value if it is stale or missing.
- **3.3** Linking a machine reads that machine's Pinside value at once.
- **3.4** PinPoint reads a machine's Pinside value successfully at most once a day. A failed read does not count toward that limit.
- **3.5** A Pinside value is cleared 7 days after it was read.
- **3.6** Only one read of a machine runs at a time. A page that needs a machine already being read waits for that read instead of starting another.
- **3.7** A failed read leaves the machine's existing Pinside value, and its clearing date, unchanged. The row or card says the read failed and why, and offers **Retry**.
- **3.8** PinPoint never keeps an older Pinside value beside a newer one: a read replaces the previous value. A saved export (§7.11) is the lasting record.
- **3.9** Pinside's estimate covers the past year of listings by default. When it rests on fewer than 5 listings, the machine shows **Based on few listings** beside its Pinside value, on the valuation card and in the report.
- **3.11** For a machine Based on few listings, the valuation card offers **Look back two years**, which reads Pinside's estimate over the past two years and shows it, with its listing count, beside the one-year value. A person can choose the two-year estimate as the machine's Pinside value instead; the choice is saved on the machine, shown wherever its Pinside value is, and lasts until a person changes it back.
- **3.10** While Pinside has not enabled price data for PinPoint's app, reads are disabled with that reason, and linking still works.

## 4. Base value and review

- **4.1** A person chooses whether a machine's base value comes from Pinside or is set by hand. A machine's base value comes from Pinside until someone sets it by hand.
- **4.2** Setting a base value by hand needs an amount and a note on how it was reached. The machine shows who set it and when.
- **4.3** Switching a machine's source keeps its hand-set amount and note, so switching back to Set by hand restores them.
- **4.4** For a linked machine, the valuation card always offers **Fetch from Pinside**, whatever the source: it reads the Pinside value and shows the estimate, its listing count and the period it covers, so a person can compare it before setting or confirming a value by hand.
- **4.5** A machine with no Pinside link, such as a homebrew, can only have its base value set by hand.
- **4.6** Each machine has a review interval of 3, 6 or 12 months, 12 by default. A person reviews a valuation by setting its base value by hand, changing an adjustment, or choosing **Mark reviewed**. The machine shows when it was last reviewed and by whom.
- **4.7** A machine not reviewed within its interval is Due for review. Its card and its report row say so, with the date it was last reviewed.

## 5. Adjustments

- **5.1** A person can add, change and remove a machine's adjustments. Each adjustment has an amount (positive, negative or zero) and a reason; both are required.
- **5.2** Each adjustment shows who last changed it and when.
- **5.3** Adjustments never expire and are kept when the Pinside link or Pinside value changes.
- **5.4** PinPoint records every change to an adjustment: who added, changed or removed it, when, and the amount and reason before and after. No screen shows this history.

## 6. The valuation card

- **6.1** A machine's page shows its valuation on a card to the people allowed to see it (§9). Nobody else sees that the card exists.
- **6.2** The card shows the base value and its source, each adjustment, the adjustment total, and the estimated value with how it was reached. On the card, a reading or a failed read replaces a line already shown rather than adding one.
- **6.3** While the machine is Reading, the card says so. When the base value comes from Pinside it hides the base value and the estimated value; adjustments stay visible and editable.
- **6.4** For a linked machine the card shows the linked Pinside entry with a way to change it, when the Pinside value was read, and Pinside attribution (§8). Missing, it says the machine has no current Pinside value and why, in place of the estimated value.
- **6.5** For an unlinked machine the card offers **Link to Pinside** and **Set by hand** (§4).
- **6.6** The card has a **Count in totals** switch, on by default. Turning it off excludes the machine from totals (§1) until someone turns it back on.

## 7. The valuations report

- **7.1** The report is Valuation View, a List Host (`list-views.md`) on its own page, titled "Valuations". Everything List View defines applies: search, filters, List Header, Saved Views, pagination, URL state, phones and the Collapse Order. Its Row Layout is a Table (list-views §6.5).
- **7.2** The columns, in order, are Machine, Owner, Availability, Base value, Listings, Adjustments, Estimated value, Updated, and Actions. Base value shows its source (Pinside, Pinside two years, or Set by hand). Listings shows how many listings a Pinside base value rests on, marked when few. Adjustments shows the adjustment total and the reasons on one line. Updated shows when the base value was read or set, or the machine's Reading, Read failed or Not linked state, and marks a machine Due for review.
- **7.3** Search matches machine names. The Primary Filters, in order, are Availability, Owner, Source (Pinside or Set by hand), Review (Due or Not due), and Totals (Counted or Excluded).
- **7.4** The Page Preset shows On the Floor and Off the Floor machines, the ones in the building.
- **7.5** Valuation View has one Summary Widget (`widgets.md`), Pinside values, whose Segments are Fresh, Set by hand, Stale, Read failed, Not linked, and Excluded. A machine excluded from totals counts only as Excluded. Each Segment sets the filters that show those machines.
- **7.6** The Table ends with a totals line covering every machine the filters match that counts toward totals, not only the current page: how many machines it covers, and the totals of the base values, adjustments and estimated values. Filtering to one owner makes it that owner's total.
- **7.7** When any machine the totals cover takes its base value from Pinside and has a stale or missing Pinside value, the totals line shows no figures. It says how many machines need fresh Pinside values and offers **Refresh totals**, which reads those machines, shows its progress (how many of how many) in the same line, and then shows the totals.
- **7.8** The totals are never partial. When a machine they cover is Missing or Unlinked, the totals line shows no figures; it says how many machines have no value and offers a filter showing them.
- **7.9** A row's ⋯ (list-views §6.6) offers **Open valuation**, **Exclude from totals** or **Count in totals**, **Mark reviewed**, and, when they apply, **Retry** for a failed read and **Link to Pinside** for an unlinked machine. An excluded machine's row shows that it is excluded.
- **7.10** A row whose machine is Reading says so in its Read cell and hides its Pinside-dependent cells until the read ends, without changing the row's height.
- **7.11** Export is the page's one page action (list-views §3.7). It exports every machine the filters match as CSV, one row per machine: its columns, with every adjustment's amount and reason together in one cell, and whether the machine is excluded from totals. The export ends with the totals line. It is available only when the totals line shows figures.

## 8. Attribution

- **8.1** Wherever a Pinside value appears — the card, the report and the CSV — it is credited "Price data from Pinside" and links to the machine's Pinside page. This is a condition of Pinside's price data.

## 9. Permissions

- **9.1** The manage-valuations capability, an admin-tier grant, lets a person see and edit every machine's valuation, link machines to Pinside, read Pinside values, and open and export the report.
- **9.2** A machine's owner can see and edit their own machine's valuation, with the same actions as 9.1 for that machine only. They cannot open the report.
- **9.3** Nobody else sees any valuation data. Valuations never appear on public pages, in the public machine export, or to signed-out visitors.

## 10. Pinside connection

- **10.1** Admin Integrations has a Pinside section where an admin enters the client ID and client secret of PinPoint's Pinside app (`admin-integrations.md` §8). The secret is stored encrypted and never shown again after saving; an admin can replace or remove it.
- **10.2** PinPoint gets and renews Pinside's access token itself from the stored credentials. Nobody enters a token.
- **10.3** The section offers **Test connection** and shows: whether Pinside has enabled price data for the app, the last successful read and the last failure, and how many machines are not linked to Pinside.
- **10.4** Removing the credentials disables linking and reads; links and adjustments are kept, and Pinside values still clear 7 days after they were read (§3.5).

## 11. Pinside facts this design depends on

Verified against Pinside's developer documentation (2026-12-10) and live calls with PinPoint's app (2026-12-16). Pinside's API is in public beta, so these may change; re-verify before relying on one.

- **11.1** Pinside's acceptable-use rules let an app keep game and price data at most 7 days and everything else at most 24 hours, forbid building a dataset of Pinside's data, and require "Price data from Pinside" with a link wherever price data is shown. Paid valuations are forbidden; these are unpaid.
- **11.2** Price data works only after Pinside approves the app; until then the price endpoints answer "not enabled for your app."
- **11.3** The app's owner needs Pinside+ Addict or higher for price data. If the membership lapses, the app keeps working 14 more days.
- **11.4** Limits are per developer account: at Addict, 2,500 calls a day, of which 1,250 can come from the app itself, and 60 a minute.
- **11.5** Machine records carry the IPDB number (not listed in the API reference; 0 when there is none, as for every 2026 game checked) and a group listing each edition of the game by name (Pro, Premium, LE) with its own entry. They carry no OPDB ID.
- **11.6** Pinside's current estimate is the trimmed median asking price of the machine's listings over the past year. By default Pinside widens that to two years when the past year has fewer than 5 listings; PinPoint turns this off and asks for two years only when a person does (§3.11).
- **11.7** The low and high Pinside shows beside an estimate are the estimate minus and plus 7.5%, not a range of real prices, so PinPoint does not use them.

---

## Known divergences (code vs spec)

| Spec   | Code today | Resolution |
| :----- | :--------- | :--------- |
| §1–§10 | Not built  | PP-nlgs3   |

---

## Changelog

Changes to this document. Divergence-table rows are working state and are not logged here.

| Date | Change |
| :-- | :-- |
| 2026-12-17 | Base value replaces the price range and midpoint: it comes from Pinside or is set by hand with a note, for any machine (§1, §4); Fetch from Pinside on the card; review intervals and Due for review (§4.6–§4.7); Pinside estimates cover one year, with a two-year look-back offered for machines with few listings (§3.9, §3.11); report columns, filters and Summary Widget follow (§7); Pinside facts on the estimate, look-back and band (§11). |
| 2026-12-16 | Created from the approved design canvas: Pinside link, value, hand-entered range, adjustments and estimated value (§1); linking (§2); Pinside values read only for the machines a page shows, at most once a day per machine, and kept 7 days (§3); hand-entered ranges (§4); adjustments (§5); the valuation card (§6); the report with owner subtotals and CSV export, with totals shown only once every value they use is fresh (§6–§7); attribution (§8); admin and owner access (§9); the Pinside connection on Admin Integrations (§10); dated Pinside facts (§11). |
