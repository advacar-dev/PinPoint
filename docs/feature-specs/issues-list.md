# Issues List — Feature Spec

**Status: draft.**

**What this document is.** The requirements for Issue View, the List Host that lists issues on `/issues` and on the Issues tab of every Collection and Tag. Behavior every List View shares lives in `docs/feature-specs/list-views.md`; this document adds only what is specific to issues. It describes the intended final state only; what the code does or used to do lives solely in the Known divergences table. Each requirement is numbered for citation. When code and spec disagree, either the code is wrong or this document gets amended — never silently neither.

**Related records.** `docs/feature-specs/list-views.md` (shared List View), `docs/feature-specs/issue-widgets.md` (the Summary Widgets on Issue View), `docs/feature-specs/collections-and-tags.md` (membership that scopes each Issues tab), `docs/feature-specs/issue-detail.md` (the page an issue row opens). Epic PP-jb9v.

---

## 1. Concepts

- **Issue View** — the List Host for issues.
- **Open statuses** — every status in the New and In Progress groups. **Closed statuses** — every status in the Closed group.
- **Machine Presence filter** — a filter on the presence of each issue's machine, so issues on machines that are not On the Floor can be shown or hidden deliberately.
- **Print options** — the page where a person chooses what a printed issue list holds and how it is ordered, previews it, and prints it.
- **Print filters** — filters a person adds on Print options. They narrow the list being printed and change nothing on the list itself.
- **Print defaults** — a signed-in person's saved print filters, ordering, and Include choices, which Print options opens with on every Issue View.

---

## 2. Hosts and Scope

- **2.1** Issue View appears on `/issues` and on the Issues tab of every Collection and Tag.
- **2.2** On an Issues tab the scope is the issues on that Collection's or Tag's machines; a Machine filter can narrow it but never widen it.
- **2.3** The page title is "Issues". Its page actions are Export (5.4) and Print issues (9.1), both in ⋯; when only one is offered, it shows as its own button (list-views §3.7). Reporting an issue stays in the app header and tab bar.
- **2.4** On an Issues tab, Export and Print issues sit in the Collection's or Tag's ⋯ (collections-and-tags 4.17), at every width.

---

## 3. Rows

- **3.1** Every issue row uses one two-line layout at every screen size. The full title is always shown, wrapping rather than truncating; line 2 always stays on one line and lines up with the title, not the status dot.
- **3.2** Line 1 shows the status dot, the title, then the status pill and the severity pill, which flow inline after the title text. The two pills wrap as a pair: when both don't fit after the title, both move to the next line together.
- **3.3** Line 2 shows the issue ID, the machine name, and the priority pill on the left, and, as a group anchored to the right end of the line, the assignee's initials, the comment count, and how long ago the issue was updated, shown as an activity icon and a short age such as “2d ago” at every screen size. The issue ID shows at every screen size and never drops.
- **3.4** The comment count shows only when the issue has at least one comment, and the assignee appears only on line 2.
- **3.5** _Retired 2026-10-11._ Rows offered inline editing of status, severity, priority, and assignee; 3.11 now forbids it. Number kept so older citations don't dangle.
- **3.6** _Retired 2026-10-11._ Rows kept their place after an inline change; with no inline editing (3.11) there is nothing to keep in place. Number kept so older citations don't dangle.
- **3.7** An unassigned issue shows an empty avatar announced as "Unassigned". Assignee names never show email addresses.
- **3.8** Rows lead with a status dot in the status color whose shape marks the status group, as Playability dots do on machine rows: a ring for New, a filled circle for In Progress, a diamond for Closed. The status pill still shows the status by name.
- **3.9** When line 2 does not fit, it drops the age first, then the comment count; then the machine name truncates, down to not showing at all, since the issue ID still names the machine; then the priority pill drops, then the assignee's initials.
- **3.10** Row fields rank, most to least important: title, status, severity, assignee, priority, machine, comment count, age, issue ID. A field that gives way for room gives way in reverse of this order, except the issue ID, which never gives way (3.3).
- **3.11** Rows never change an issue; status, severity, priority, and assignee are read-only values on the row for everyone.
- **3.12** The whole row is a link to the issue, and the machine name is its own link to the machine.
- **3.13** On List View pages, the status, severity, and priority pills have no border: a scoped exception to the design bible's chip style (§1, state colors), which keeps its border everywhere else.
- **3.14** On line 2 a separator dot appears only between two plain-text items; none sits next to a pill, an avatar, or an icon.

---

## 4. Search and Filters

- **4.1** Search matches issue titles, issue IDs (such as AFM-12), machine names and initials, people's names, description text, and comment text.
- **4.2** The Primary Filters, in order, are Machine, Status, Severity, Assignee, Priority, and Machine Presence.
- **4.3** The Secondary Filters, in order, are Created, Updated, Frequency, Machine owner, Machine tag, Machine collection, Reporter, and Watching. Machine tag and Machine collection follow collections-and-tags §12.
- **4.4** Status offers every status grouped by status group; selecting a group selects all its statuses. The control reads "Open" when exactly the Open statuses are selected.
- **4.5** Machine searches machines by name and initials, leaving out Removed machines unless Machine Presence includes Removed, and offers a My machines shortcut (machines the person owns, other than Removed ones). A machine already selected stays listed.
- **4.6** Assignee searches people by name and offers Me and Unassigned shortcuts.
- **4.7** Machine Presence offers every presence state.
- **4.8** Created and Updated are date ranges. A Created or Updated day is a calendar day on the collective's local clock, America/Chicago, daylight saving included: a range runs from local midnight starting its first day up to, but not including, local midnight after its last day.
- **4.9** Me, My machines, Watching, and Machine collection appear only to signed-in people.
- **4.10** Machine owner searches people by name and offers Me and Unassigned shortcuts; Unassigned matches machines with no owner. Reporter searches people by name and offers a Me shortcut.

---

## 5. Sorting, Export, and Display

- **5.1** Sort options are Updated, Created, Issue ID, Severity, Priority, and Assignee, each in either direction. The default is Updated, newest first.
- **5.2** Assignee sorts by the assignee's display name, unassigned last; ties fall back to Updated, newest first.
- **5.3** Every sort is deterministic: ties end in issue ID order.
- **5.4** Export downloads a CSV of every issue matching the current View Configuration across all pages, within the Surface's scope. It is offered only to signed-in people.
- **5.5** Display holds what list-views 5.6 names.

---

## 6. Page Preset and Built-in Views

- **6.1** The Page Preset is Open issues: Open statuses, Machine Presence On the Floor, sorted by Updated, newest first.
- **6.2** `/issues` and every Issues tab offer four Built-in Views, in order: **Open issues** (the Page Preset); **My issues** (Open statuses assigned to the viewer, every presence except Removed, Updated newest first); **Unassigned** (Open statuses with no assignee, On the Floor, Updated newest first); **Recently fixed** (status Fixed, every presence except Removed, Updated newest first).
- **6.3** My issues appears only to signed-in people.
- **6.4** Removed machines' issues appear only when a person sets Machine Presence to include Removed; no Built-in View includes them.

---

## 7. URL State

- **7.1** Canonical parameters are `q`, `status`, `severity`, `priority`, `machine`, `assignee`, `presence`, `created`, `updated`, `frequency`, `owner`, `tag`, `collection`, `reporter`, `watching`, `sort`, `dir`, `page`, `pageSize`, and `view`.
- **7.2** The older parameters `page_size`, a composite `sort` such as `updated_desc`, `include_inactive_machines`, and the separate created and updated date bounds open correctly and are rewritten to the canonical form (list-views §9.4).
- **7.3** Machine values are machine initials; people are stable IDs plus the `me` and `unassigned` sentinels; `me` means whoever is viewing.
- **7.4** A link to Issues for one machine, from a machine page or a Machine View cell, also sets Machine Presence to every presence state, so the machine's issues show whatever its presence.

---

## 8. Returning to the List

- **8.1** The Issues tab in the app navigation follows list-views §11: it reopens the last Issue View configuration used in the current browser session, and a new session opens the list as list-views §10.10 describes.

---

## 9. Printing

- **9.1** Print issues opens Print options for every issue matching the current View Configuration across all pages, within the Surface's scope. It is offered to everyone, signed in or not.
- **9.2** Print options is a page of its own. Cancel returns to the list as it was.
- **9.3** Print options shows the list's own filters, read-only, and says they are changed on the list.
- **9.4** A person can add any Primary or Secondary Filter (4.2, 4.3) as a print filter, except one the list already sets. Print filters only narrow the list.
- **9.5** A print filter can be changed in place, with the same control the list uses for that filter, or removed.
- **9.6** Print options offers, in order, Group by, Sort by, Direction, and Split pages by.
- **9.7** Group by and Split pages by offer None, Machine, Status, Severity, Priority, Created, Updated, Assignee, Frequency, Reporter, Machine owner, Machine presence, and Machine tag. Sort by offers the same fields without None, plus Issue ID.
- **9.8** Machine tag asks for a tag type and offers only single-choice tag types, so every issue prints exactly once. Issues on a machine with no tag of that type form their own group, last.
- **9.9** Created and Updated group by how long ago: Today, Yesterday, This week, This month, and Over a month ago, on the collective's local clock (4.8).
- **9.10** Groups and split pages follow the field's own order: statuses in status order, severity most severe first, priority highest first, frequency most frequent first, presence On the Floor first, Created and Updated newest first, and names alphabetically, with Unassigned and no tag last.
- **9.11** Within a group, issues follow Sort by and Direction, and ties end in issue ID order (5.3).
- **9.12** Direction names its two choices for the field being sorted, such as Newest first and Oldest first, or A–Z and Z–A.
- **9.13** Split pages by starts each of its values on a new page. When Group by and Split pages by name the same field, the issues are not grouped.
- **9.14** Include offers the issue description and a notes line.
- **9.15** Print options opens with Group by Machine, Sort by Created newest first, Split pages by None, the description off, and the notes line on, unless the person has print defaults.
- **9.16** A signed-in person can save the print filters, the four ordering choices, and the Include choices as their print defaults. The list's own filters are never saved.
- **9.17** The save action reads as saved while the current choices match the person's print defaults. For a person who is not signed in it is unavailable, and says that signing in enables it.
- **9.18** Print options shows how many issues and pages will print. When no issue matches, it says so and Print is unavailable.
- **9.19** Print options previews the sheets one page at a time. On phones the preview opens from a Preview action.
- **9.20** Print uses the browser's own print dialog; nothing is downloaded.

### Sheets

- **9.21** Sheets are US Letter and black and white: black text and black lines only, with no grey, no color, and no text smaller than 9 points.
- **9.22** The list's first sheet starts with a header: the list's name, the issue count, and a line naming the active filters. The list's name is "Issues" on `/issues`, and the Collection's or Tag's name, labeled Collection or Tag, on an Issues tab.
- **9.23** With Split pages by set, each value's first sheet starts with the header, titled with the value and that value's issue count, under the list's name.
- **9.24** Each issue prints on two lines beside a tick box: the issue ID and title, then the machine, severity, status, priority, and a date.
- **9.25** The machine is left off an issue's lines when the sheet is grouped or split by machine.
- **9.26** The date is the Created date when the list is sorted, grouped, or split by Created, and the Updated date otherwise, labeled as which.
- **9.27** The status prints with its status group's mark, matching the row's status dot shapes (3.8): a ring for New, a filled circle for In Progress, a diamond for Closed.
- **9.28** The assignee does not print.
- **9.29** With both the description and the notes line included, the description prints under the issue's two lines and the notes line beside them. With only one included, it takes the column beside the two lines. With neither, the two lines use the full width.
- **9.30** A group heading names the group and its issue count, and repeats at the top of every sheet the group continues onto.
- **9.31** Every sheet ends with a footer: when it was printed, the list's address, and the page number.
- **9.32** Print options offers a reset that returns every print choice to the person's print defaults, or to the defaults in 9.15 for a person without any. It is unavailable while the choices already match.
- **9.33** On desktop, Print, the save action, and the reset stay in view while the options scroll.

---

## Known divergences (code vs spec)

| Requirement | Divergence | Resolution |
| :-- | :-- | :-- |
| 4.3, 4.9, 7.1 | There are no Machine tag or Machine collection Secondary Filters and no `tag` or `collection` parameters; the Secondary Filters are Created, Updated, Frequency, Machine owner, Reporter, and Watching. | PP-wqit.15 |
| §9 | Printing is not built. | PP-w87dy |

---

## Changelog

| Date | Change |
| :-- | :-- |
| 2026-12-05 | Printing (§9): Print opens Print options, a page of its own showing the list's filters, print filters, Group by, Sort by, Direction, Split pages by, Include, saved print defaults with a reset, a count, and a page preview; Letter black-and-white sheets with a header, two-line issues, repeating group headings, and a footer. Print joins Export as a page action (2.3, 2.4); Print options, Print filters, and Print defaults join the concepts (§1). |
| 2026-11-23 | §5 and 5.5: View options is renamed Display (list-views 5.5, 5.6). |
| 2026-11-21 | 2.3: Export, the page's only action, is its own button rather than ⋯'s only entry. |
| 2026-11-20 | On line 2 the machine name gives way before the priority pill and the assignee: it truncates, down to not showing, after the age and comment count drop (3.9); the field ranking moves machine below priority (3.10). |
| 2026-11-15 | Line 2 puts the assignee, comment count, and age in a group anchored to the right end (3.3); separator dots only between plain-text items (3.14); the priority stays a pill. |
| 2026-10-12 | Issue rows: a leading status dot shaped by status group, with the status pill kept (3.2, 3.8); line 2 lines up with the title (3.1); the age shows as an activity icon and “2d ago” at every width (3.3); the status and severity pills wrap as a pair (3.2); the issue ID shows at every screen size, phones included (3.3, 3.10); the comment count returns on line 2 when above zero, dropping right after the age (3.3, 3.4, 3.9, 3.10). |
| 2026-10-11 | Primary Filters reordered by field importance: Machine, Status, Severity, Assignee, Priority, Machine Presence (4.2). Issue View's only page action is ⋯, holding Export, on `/issues` and in the Collection's or Tag's ⋯ on an Issues tab, at every width (2.3, 2.4); Export is offered only to signed-in people (5.4). |
| 2026-10-11 | Issue rows redesigned: one layout at every width with a one-line line 2 and a drop order (3.1, 3.9), status and severity pills on line 1 and no status icon (3.2, 3.8), line 2 order with the issue ID desktop only (3.3), no comment count (3.4), field importance (3.10), no inline editing (3.11; 3.5 and 3.6 retired), whole-row link (3.12), borderless pills on List View pages (3.13). |
| 2026-10-07 | Owner Collections retired; the Issues tab appears on every Collection and Tag (2.1). |
| 2026-10-07 | Created and Updated days are the collective's local days, America/Chicago (4.8). |
| 2026-10-05 | Machine tag and Machine collection Secondary Filters (4.3, 4.9) and their `tag` and `collection` parameters (7.1). |
| 2026-10-04 | Search also matches description text (4.1). Machine owner offers Me and Unassigned shortcuts and Reporter offers Me (4.10). |
| 2026-10-03 | Machine and My machines leave out Removed machines unless Machine Presence includes Removed (4.5). |
| 2026-10-03 | §3.1: on a narrow phone the second line wraps rather than truncating. |
| 2026-10-02 | Created from the approved list-framework design: two-line rows with inline editing, Primary and Secondary Filters including Machine Presence, sorting and export rules, the Open issues Page Preset and four Built-in Views, and canonical URL state with aliases for older parameters. |
