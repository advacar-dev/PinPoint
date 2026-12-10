# Users List — Feature Spec

**Status: draft.**

**What this document is.** The requirements for User View, the List Host that lists people on the admin Users page. Behavior every List View shares lives in `docs/feature-specs/list-views.md`; this document adds only what is specific to people. It describes the intended final state only; what the code does or used to do lives solely in the Known divergences table. Each requirement is numbered for citation. When code and spec disagree, either the code is wrong or this document gets amended — never silently neither.

**Related records.** `docs/feature-specs/list-views.md` (shared List View, including the Table Row Layout), `docs/feature-specs/machine-views.md` (the Machines list a machine count opens), `pinpoint-design-bible` §5 (List Page archetype). Email visibility follows CORE-SEC-007.

---

## 1. Concepts

- **User View** — the List Host for people.
- **Active** — a person who has created an account.
- **Invited** — a person an admin has added who has not yet created an account. An invite has no expiry.
- **Organization account** — the account that stands for the organization running PinPoint, such as the Austin Pinball Collective. Machines it owns are the organization's own (coin-door-stickers §2.7). There is at most one.
- **Viewer** — the admin looking at the page.

---

## 2. Hosts and Scope

- **2.1** User View appears only on the admin Users page, and only to people with admin access.
- **2.2** The scope is every Active and every Invited person.
- **2.3** The page title is "Users". Its one page action is Invite user, the page's create action (list-views §3.8).
- **2.4** User View's Row Layout is a Table (list-views §6.5).

---

## 3. Columns

- **3.1** The columns, in order, are User, Role, Status, Machines, Email, Last sign-in, Joined, and Actions.
- **3.2** User shows the person's avatar, then their full name; the Viewer's own line adds "(you)". An Invited person's avatar has a dashed outline. The Organization account adds an Organization badge after its name.
- **3.3** An Active person's name opens their person card on hover and links to their profile. An Invited person's name is plain text.
- **3.4** Role shows the role's name in that role's color.
- **3.5** Status shows "Active", or for an Invited person "Invited" with the date the invite was last sent. Active reads muted so that Invited stands out.
- **3.6** Machines shows how many machines the person owns, as a link to Machines filtered to that owner. A person who owns none shows a muted dash that is not a link. Invited people can own machines and are counted the same way.
- **3.7** Email is hidden on every line until the Viewer turns on Show emails in the Email column's header; then every line shows its email with a Copy button. Show emails starts off whenever the page loads.
- **3.8** Last sign-in shows how long ago an Active person last signed in, as a short age such as "2h ago". An Invited person shows a dash.
- **3.9** Joined shows the month and year an Active person created their account. An Invited person shows a dash.
- **3.10** When the Table does not fit (list-views §8.25), columns drop in this order: Joined, Last sign-in, Email, Status. User, Role, Machines, and Actions never drop.
- **3.11** On phones each person is a two-line row (list-views §7.13). Line 1 holds the avatar, the name, and, at the right, the machine count. Line 2 holds the role and, for an Invited person, the invite status. Each row ends with ⋯.

---

## 4. Row Actions

- **4.1** For an Active person, ⋯ offers View profile; View owned machines, when they own at least one; Copy email; then a Role section listing Admin, Technician, Member, and Guest with the current role checked.
- **4.2** For an Invited person, ⋯ offers Resend invite; Copy email; the Role section; then, separated at the end, Remove invitation, which asks for confirmation before removing.
- **4.3** Choosing Admin in the Role section asks for confirmation before making the person an admin. Choosing any other role changes the person's role immediately. Either way, the change is confirmed once made.
- **4.4** An admin cannot change their own role. On the Viewer's own line the other roles are disabled, and the Role section says once why: "You can't demote yourself".
- **4.5** ⋯ is headed by the person's name with their email beneath it.
- **4.6** ⋯ for an Active or Invited person offers Organization account, a checkbox that is checked on the Organization account's line. Checking it makes that person the Organization account in place of any other; unchecking it leaves none. Either takes effect immediately and is confirmed once made. An Invited person who is the Organization account remains it after creating an account.

---

## 5. Search and Filters

- **5.1** Search matches people's first and last names. It never matches email addresses.
- **5.2** The Primary Filters, in order, are Role, Status, and Machines. There are no Secondary Filters.
- **5.3** Role offers the four roles. Status offers Active and Invited. Machines offers Owns machines and Owns none.

---

## 6. Sorting and Display

- **6.1** Sort options are Last name, First name, Role, Machines, and Last sign-in, each in either direction. The default is Last name, A to Z.
- **6.2** The User column header sorts by Last name; the Role, Machines, and Last sign-in headers sort by their own column (list-views §6.7). Status, Email, and Joined are not sortable.
- **6.3** Role sorts Admin, Technician, Member, Guest.
- **6.4** Last sign-in sorts most recent first by default; Invited people sort last in either direction.
- **6.5** Every sort is deterministic: ties fall back to last name, then first name.
- **6.6** _Retired 2026-12-10._ The Users page offers no Export. Number kept so older citations don't dangle.
- **6.7** Display holds what list-views 5.6 names.

---

## 7. Summary Widgets

- **7.1** _Retired 2026-12-10._ User View shows no Summary Widgets. Number kept so older citations don't dangle.

---

## 8. Page Preset and Built-in Views

- **8.1** The Page Preset is Everyone: every role and status, sorted by Last name, A to Z.
- **8.2** User View offers five Built-in Views, in order: **Everyone** (the Page Preset); **Active** (Status Active); **Invited** (Status Invited); **Staff** (Role Admin or Technician); **Machine owners** (Machines: Owns machines). Each sorts by Last name, A to Z.

---

## 9. URL State

- **9.1** Canonical parameters are `q`, `role`, `status`, `machines`, `sort`, `dir`, `page`, `pageSize`, and `view`.
- **9.2** Role values are `admin`, `technician`, `member`, and `guest`; status values are `active` and `invited`; machines values are `some` and `none`.

---

## Known divergences (code vs spec)

| Requirement | Divergence | Resolution |
| :-- | :-- | :-- |
| All | The Users page is a plain table of name, email, status, an inline role select, and Resend and Remove buttons; it is not built on List View, has no search, filters, sorting, pagination, Built-in Views, Last sign-in, or Joined, and shows every email. | Implementation of this spec |

---

## Changelog

| Date | Change |
| :-- | :-- |
| 2026-12-10 | Added the Organization account: a concept, a badge after its name, and a checkbox in ⋯ (§1, §3.2, §4.6). |
| 2026-12-10 | Removed Export and the Summary Widgets (§2.3, §6.6, §7.1). One Show emails toggle replaces per-line Show buttons, and ⋯ shows the person's email (§3.7, §3.11, §4.5). Active reads muted (§3.5). The self-demotion reason shows once (§4.4). Last seen is renamed Last sign-in (§3.1, §3.8, §3.10, §6.1–§6.4). |
| 2026-12-05 | Created from the approved Users list design: a Table of people with hidden-by-default emails, machine counts that open Machines, a per-person ⋯ menu holding role changes and invite actions, name search, Role, Status, and Machines filters, five Built-in Views, and CSV export. |
