# Accounts — Feature Spec

**Status: draft.**

**What this document is.** The requirements for creating a PinPoint account. It describes the intended final state only; what the code does or used to do lives solely in the Known divergences table. Each requirement is numbered for citation. When code and spec disagree, either the code is wrong or this document gets amended — never silently neither.

**Related records.** `docs/feature-specs/users-list.md` (inviting and managing people), `docs/feature-specs/reporting.md` (guest reports).

---

## 1. Creating an account

- **1.1** A person creates an account with their name and email address, or with Discord.
- **1.2** PinPoint emails a link to the address. The account becomes active when the person opens it.
- **1.3** After opening the link, the person chooses a password.
- **1.4** An invited person receives their role, machines and past reports when their account becomes active.
- **1.5** A guest's past reports join their account when it becomes active.
- **1.6** The invite email's link opens signup with the invited address filled in.

---

## Known divergences (code vs spec)

| Requirement | Divergence | Resolution |
| :-- | :-- | :-- |
| §1 | Signup does not follow these steps yet. | PR "Choose a password after confirming your email" |

---

## Changelog

| Date       | Change                                                 |
| :--------- | :----------------------------------------------------- |
| 2026-12-30 | Created with the requirements for creating an account. |
