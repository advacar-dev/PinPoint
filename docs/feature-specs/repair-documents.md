# Repair Documents — Feature Spec

**Status: draft.**

**What this document is.** The requirements for listing a machine's manuals, schematics, and other repair documents on its issues. No implementation detail — design records and code carry that. It describes the intended final state only; what the code does or used to do lives solely in the Known divergences table. Each requirement is numbered for citation. When code and spec disagree, either the code is wrong or this document gets amended — never silently neither.

**Related records.** Figma https://www.figma.com/design/13NFFDmD3OhTlwfb1FGXX2, page "Issue page · Repair documents" (approved 2027-01-01). `docs/feature-specs/issue-detail.md` (§11.4 and §12.3, where the section sits on the page). GitHub Issue #2923.

---

## 1. Concepts

- **Kineticist** — a pinball site that keeps a library of game files and offers them through its API. Kineticist hosts the files; PinPoint lists them and links to them.
- **Repair document** — a file in Kineticist's library of one of four kinds: manual, schematic, parts list, or instruction card.
- **Stored list** — PinPoint's own copy of each document's name, kind, file format, size, and models. It never includes the files themselves.
- **Repair documents section** — the section of the issue detail page that lists the repair documents for the issue's machine.

## 2. Data

- **2.1** PinPoint takes repair documents from Kineticist's API. (Verified 2027-01-02: files are listed by OPDB id, and storing a copy of the list is allowed with an API key. The API is in early access and may change.)
- **2.2** PinPoint refreshes the stored list once a day.
- **2.3** A refresh makes the stored list match Kineticist's: a document removed there disappears from PinPoint at the next refresh.
- **2.4** A refresh that fails or comes back incomplete leaves the stored list unchanged.
- **2.5** Rendering a page never contacts Kineticist. Only opening a document does.
- **2.6** A machine's repair documents are those Kineticist lists for its exact model. A document listed only for another edition of the same game is not included.
- **2.7** PinPoint never lists ROM files.
- **2.8** A machine whose model has no OPDB id has no repair documents.

## 3. Repair documents section

- **3.1** The section is titled Repair documents and shows one row per document: its name as Kineticist gives it, its kind, its file format, and its size.
- **3.2** A document's name is shown in full, wrapping onto as many lines as it needs.
- **3.3** The rows are grouped in the order manuals, schematics, parts lists, instruction cards, and sorted by name within each kind.
- **3.4** With more than four documents, the section shows the first four and a control that names the total and shows the rest in place.
- **3.5** When the machine has no repair documents, the section is not rendered. No empty state takes its place.
- **3.6** The section credits Kineticist as the source of the data, with a link to its site that opens in a new tab. (Verified 2027-01-01: Kineticist requires a visible credit with a link on every page showing its data. This may change.)
- **3.7** On mobile, each row's touch target is at least 44px tall.

## 4. Opening a document

- **4.1** Selecting a row opens the document in a new tab.
- **4.2** When the document can't be opened, including when Kineticist's download limit has been reached, the viewer sees an error that says so.
- **4.3** PinPoint's Kineticist key is never sent to a viewer's browser.

## 5. Access

- **5.1** Only signed-in viewers see the section and can open its documents. Signed-out visitors see nothing in its place. Every download counts against PinPoint's daily allowance. (Verified 2027-01-01: 1,000 requests a day on the free tier. This may change.)
- **5.2** PinPoint offers no way to add, edit, or hide a repair document.

## 6. Placement

- **6.1** On desktop, the section sits in the issue detail page's right column, between Details and Other issues.
- **6.2** On mobile, the section sits at the end of the Details tab.

## Known divergences

| Requirement | Divergence | Resolution |
| :-- | :-- | :-- |
| §2–§6 | Not built: PinPoint stores no list of repair documents and shows no section. | #2923 |

## Changelog

| Date | Change |
| :-- | :-- |
| 2027-01-01 | Initial draft: Kineticist's manuals, schematics, parts lists, and instruction cards for the machine's exact model, a daily stored list, the section and its credit, signed-in access, and placement on the issue detail page. |
