# Machine Valuations — Feature Spec

**Status: draft.**

**What this document is.** The requirements for machine valuations: an estimated replacement value for each machine, built from Pinside's market price range plus hand-entered adjustments, and a report that totals them for the collective's insurance. It describes the intended final state only; what the code does or used to do lives solely in the Known divergences table. Each requirement is numbered for citation. When code and spec disagree, either the code is wrong or this document gets amended — never silently neither.

**Related records.** Bead PP-nlgs3 (design decisions and the live API findings). Design canvas "Machine valuations" (report, valuation card in its normal, expired and hand-entered states, and the Pinside section of Admin Integrations), which owns the exact copy. `docs/feature-specs/admin-integrations.md` (the page that hosts the Pinside section).

---

## 1. Concepts

- **Pinside link** — which Pinside machine entry a machine is, if any: one entry per machine, chosen by a person. The link is an identifier, not Pinside data, and is kept until a person changes or removes it.
- **Pinside value** — what Pinside reported for a linked machine on one read: the low and high of its price range and Pinside's own estimate. It belongs to Pinside and is kept at most 7 days (§3.5).
- **Hand-entered range** — a low and high typed by a person for a machine that has no Pinside link. It belongs to PinPoint and never expires.
- **Range** — the machine's current low and high: the Pinside value while it is current, otherwise the hand-entered range. A linked machine never uses a hand-entered range (§4.2).
- **Midpoint** — halfway between the range's low and high. Always computed, never stored or typed.
- **Adjustment** — a signed dollar amount with a reason, recording something that moves this machine's value away from the market (a topper, playfield wear, missing parts). A machine has any number of adjustments. An amount of $0 is allowed, so a reason can be recorded without changing the value.
- **Estimated value** — the midpoint plus the sum of the machine's adjustments. A machine with no current range has no estimated value, whatever its adjustments.

A Pinside value is **fresh** for 1 day after it was read and **stale** after that, until it is cleared at 7 days (§3.5).

A machine's **valuation state** is one of:

- **Valued** — it has a current range, so it has an estimated value.
- **Reading** — PinPoint is reading its Pinside value. Nothing that depends on that value is shown until the read ends (§6.3, §7.5).
- **Missing** — it is linked but has no current Pinside value: it has never been read, or its reads failed until the value passed 7 days.
- **Unlinked** — no Pinside link and no hand-entered range.

A machine can be **excluded from totals**: listed in the report but left out of its totals and subtotals. The exclusion is either **for this view**, lasting until the report is reopened, or **saved** on the machine, lasting until a person includes it again (§7.9).

## 2. Linking a machine to Pinside

- **2.1** A person links a machine by searching Pinside's machine list and choosing one entry. PinPoint never links a machine on its own.
- **2.2** The search starts pre-filled from the machine's name. Each result shows its title, manufacturer and year, so editions of the same game (Pro, Premium, LE) are told apart before one is chosen.
- **2.3** When the machine's IPDB number matches exactly one Pinside entry, that entry is offered first as a suggestion; it is linked only when the person confirms it.
- **2.4** Changing or removing a machine's link clears its Pinside value at once. Adjustments are kept.
- **2.5** Linking a machine that has a hand-entered range asks for confirmation and then discards the hand-entered range (§4.2).

## 3. Pinside values

- **3.1** PinPoint reads a machine's Pinside value only when a page needs it: a report row on screen, the machine's valuation card, or the totals when a person asks for them (§7.4). It never reads on a schedule, or for machines nobody is looking at.
- **3.2** Opening the report reads the stale and missing values of the machines on the current page only. Changing the page or the filters reads the newly shown machines the same way. Opening a valuation card reads that machine's value if it is stale or missing.
- **3.3** Linking a machine reads that machine's Pinside value at once.
- **3.4** PinPoint reads a machine's Pinside value successfully at most once a day. A failed read does not count toward that limit.
- **3.5** A Pinside value is cleared 7 days after it was read.
- **3.6** Only one read of a machine runs at a time. A page that needs a machine already being read waits for that read instead of starting another.
- **3.7** A failed read leaves the machine's existing Pinside value, and its clearing date, unchanged. The row or card says the read failed and why, and offers **Retry**.
- **3.8** PinPoint never keeps an older Pinside value beside a newer one: a read replaces the previous value. A saved export (§7.8) is the lasting record.
- **3.9** When Pinside's estimate rests on few recent sales, the machine shows **Based on few sales** beside its Pinside value, on the valuation card and in the report. PinPoint asks Pinside to look further back for sales when the recent year has too few.
- **3.10** While Pinside has not enabled price data for PinPoint's app, reads are disabled with that reason, and linking still works.

## 4. Hand-entered ranges

- **4.1** A machine with no Pinside link can have a low and high typed by a person, for games Pinside does not carry such as homebrews. The machine shows who entered it and when.
- **4.2** A linked machine never has a hand-entered range. Its range comes only from Pinside.

## 5. Adjustments

- **5.1** A person can add, change and remove a machine's adjustments. Each adjustment has an amount (positive, negative or zero) and a reason; both are required.
- **5.2** Each adjustment shows who last changed it and when.
- **5.3** Adjustments never expire and are kept when the Pinside link or Pinside value changes.
- **5.4** PinPoint records every change to an adjustment: who added, changed or removed it, when, and the amount and reason before and after. No screen shows this history.

## 6. The valuation card

- **6.1** A machine's page shows its valuation on a card to the people allowed to see it (§9). Nobody else sees that the card exists.
- **6.2** The card shows the range, Pinside's estimate, the midpoint, each adjustment, the adjustment total, and the estimated value with how it was reached.
- **6.3** While the machine is Reading, the card says so. It hides the range, Pinside's estimate, the midpoint and the estimated value; adjustments stay visible and editable.
- **6.4** For a linked machine the card shows the linked Pinside entry with a way to change it, when the Pinside value was read, and Pinside attribution (§8). Missing, it says the machine has no current Pinside value and why, in place of the estimated value.
- **6.5** For an unlinked machine the card offers **Link to Pinside** and the hand-entered range (§4).

## 7. The valuations report

- **7.1** One report lists every machine with its owner, availability, range, Pinside estimate, midpoint, adjustment total, estimated value, each adjustment's reason, and when its range was read or entered.
- **7.2** The report filters by availability and by owner. It opens showing On the Floor and Off the Floor machines, the ones in the building. It shows 10 machines per page.
- **7.3** The totals cover every machine the filters match that is not excluded from totals, not only the current page: how many machines they cover, and the totals of the midpoints, adjustments and estimated values.
- **7.4** When any linked machine the totals cover has a stale or missing Pinside value, the totals are not shown. In their place the report says how many machines need fresh Pinside values and offers **Refresh totals**, which reads those machines, shows its progress (how many of how many), and then shows the totals.
- **7.5** A row whose machine is Reading says so and hides its Pinside-dependent cells until the read ends.
- **7.6** The totals are never partial. When a machine they cover is Missing or Unlinked, the totals are not shown; in their place the report lists those machines, each with its way forward: **Retry** for a failed read, **Link to Pinside** or a hand-entered range for an unlinked machine, and **Exclude from totals** for either.
- **7.7** **Group by owner** sorts the report by owner and adds a subtotal for each owner, shown, hidden and marked under the same rules as the totals (§7.3–§7.6).
- **7.8** The report exports every machine the filters match as CSV, one row per machine: its columns, with the adjustment total in one column, every adjustment's amount and reason together in one cell, and whether the machine is excluded from totals. The export ends with the totals. It is available only when the totals are shown (§7.4, §7.6).
- **7.9** Each row has an **In totals** checkbox, checked by default. Unchecking it excludes the machine for this view; the row then offers to save the exclusion. A saved exclusion shows on the row in every later view, and checking the box again removes it.
- **7.10** Whenever any machine the filters match is excluded, the totals say how many they exclude, and the excluded rows are marked as excluded.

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
- **11.5** Machine records carry the IPDB number (not listed in the API reference), and editions of one game are separate entries that share a parent entry.

---

## Known divergences (code vs spec)

| Spec | Code today | Resolution |
| :-- | :-- | :-- |
| §1–§10 | Not built | PP-nlgs3 |
| §3.9 | How to tell that Pinside's estimate rests on few sales is unconfirmed until Pinside enables price data | Verify against a live price response (PP-nlgs3) |

---

## Changelog

Changes to this document. Divergence-table rows are working state and are not logged here.

| Date | Change |
| :-- | :-- |
| 2026-12-16 | Created from the approved design canvas: Pinside link, value, hand-entered range, adjustments and estimated value (§1); linking (§2); Pinside values read only for the machines a page shows, at most once a day per machine, and kept 7 days (§3); hand-entered ranges (§4); adjustments (§5); the valuation card (§6); the report with owner subtotals and CSV export, with totals shown only once every value they use is fresh (§6–§7); attribution (§8); admin and owner access (§9); the Pinside connection on Admin Integrations (§10); dated Pinside facts (§11). |
