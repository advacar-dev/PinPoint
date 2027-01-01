# Accounts — Feature Spec

**Status: draft.**

**What this document is.** The requirements for creating a PinPoint account and signing in to it. It describes the intended final state only; what the code does or used to do lives solely in the Known divergences table. Each requirement is numbered for citation. When code and spec disagree, either the code is wrong or this document gets amended — never silently neither.

**Related records.** `docs/feature-specs/users-list.md` (inviting and managing people), `docs/feature-specs/reporting.md` (guest reports).

---

## 1. Creating an account

- **1.1** A person creates an account with their name and email address, with Google, or with Discord.
- **1.2** PinPoint emails a link to a person who signs up with an email address. The account becomes active when they open it.
- **1.3** After opening the link, the person chooses a password.
- **1.4** An invited person receives their role, their machines, and the issues recorded as reported by them when their account becomes active.
- **1.5** Issues a person reported without an account, using the same email address, join their account when it becomes active.
- **1.6** The invite email's link opens signup with the invited address filled in.
- **1.7** Every account has the email address of the person it belongs to. PinPoint has no accounts that sign in with a username.
- **1.8** An account created with Google or Discord, using an address that provider has verified, is active immediately and has no password until the person sets one.

---

## 2. Sign-in Terms

- **Passkey** — a sign-in credential kept on a person's device or in their password manager and unlocked with a fingerprint, face, or device PIN.
- **Second step** — proof, after a password, Google, or Discord, that the person signing in owns the account.
- **Emailed code** — a short code PinPoint sends to the account's email address.

---

## 3. Signing In

- **3.1** A person signs in with a passkey, a password, Google, or Discord.
- **3.2** Signing in with a passkey needs no email address and no second step.
- **3.3** PinPoint asks the device to check the person's fingerprint, face, or PIN each time a passkey is used.
- **3.4** A person whose account uses the second step completes it after signing in with a password, Google, or Discord. Opening a signup or password reset link from their email also completes it.
- **3.5** Until the second step is complete, PinPoint treats the person as signed out everywhere. They can only finish signing in or cancel.
- **3.6** A person stays signed in on a device until they sign out. The second step is asked once per sign-in.
- **3.7** After the second step, the person lands on the page they were opening.
- **3.8** Signing in with a Google or Discord account whose verified email address already belongs to a PinPoint account opens that account. It never creates a second one.
- **3.9** Signing in with a Google or Discord account whose email address matches no PinPoint account creates a new account. An invite sent to a different address does not apply to it.
- **3.10** PinPoint offers a passkey only where the browser supports one. Cancelling a passkey or failing to use it leaves the other ways to sign in available.
- **3.11** Where a browser inside another app cannot use Google or a passkey, PinPoint says so and offers the other ways to sign in.

---

## 4. The Second Step

- **4.1** Admins must use the second step. Anyone else can turn it on or off for their own account.
- **4.2** The second step is a passkey or an emailed code. A person who has a passkey is offered it first, and can always choose the emailed code instead.
- **4.3** An emailed code is always available and needs no setup. After Google or Discord, the person enters their account's email address to get one.
- **4.4** An emailed code works once and expires. Asking for a new code cancels the previous one.
- **4.5** PinPoint limits how many codes a person can ask for and how many wrong codes they can enter.
- **4.6** PinPoint never sends codes by text message and does not use authenticator apps.
- **4.7** A person who becomes an admin completes the second step the next time they open PinPoint.
- **4.8** When a person turns the second step on, PinPoint shows the passkeys on their account so they can remove any they do not recognize, signs out their other devices, and ends their approved connections.
- **4.9** When a person becomes an admin, PinPoint removes the passkeys on their account, signs out their devices, and ends their approved connections. They can add a passkey and approve the app again. The same happens once for existing admins when the second step becomes required.

---

## 5. Managing Sign-in Methods

- **5.1** On Authentication & Accounts, a person can add, name, and remove their own passkeys, and sees when each was added and last used.
- **5.2** On Authentication & Accounts, a person can turn the second step on or off.
- **5.3** An admin sees that the second step is required and cannot turn it off.
- **5.4** After a person signs in without a passkey, PinPoint offers to add one. Declining stops the offer on that device.
- **5.5** PinPoint emails a person when a passkey is added to or removed from their account, and when the second step is turned off.
- **5.6** On Authentication & Accounts, a person can connect and disconnect Google and Discord. They always keep a password, Google, or Discord as a way to sign in.
- **5.7** PinPoint asks Google only for the person's name, email address, and profile picture.
- **5.8** On Authentication & Accounts, a person can sign out every other device. Changing or resetting a password does the same.
- **5.9** Adding a passkey or turning the second step off first asks for a passkey or an emailed code, unless the person used one in the last 10 minutes.
- **5.10** Authentication & Accounts is its own page, separate from Settings. A person opens it from Settings or from the account menu. It also holds their email address, password, Pinball Map connection, and account deletion.

---

## 6. Losing a Device

- **6.1** A person who loses a device signs in with their password, Google, or Discord and an emailed code, then removes the lost device's passkey and signs out their other devices.
- **6.2** A person who can no longer receive email at their account's address asks an admin for help.

---

## 7. Connected Apps

- **7.1** Approving an app's connection to PinPoint over MCP requires a completed sign-in, including the second step.
- **7.2** An approved connection is never asked for a second step.
- **7.3** Turning the second step off, and adding or removing a sign-in method, never ends or interrupts an approved connection.
- **7.4** Signing out every other device, changing or resetting a password, becoming an admin, and turning the second step on end the person's approved connections. They can approve the app again.

---

## Known divergences (code vs spec)

| Requirement | Divergence | Resolution |
| :-- | :-- | :-- |
| 1.1, 3–7 | Google, passkeys, and the second step are not built. | Google ships first, then passkeys, then the second step. |
| 3.6 | The login form has a "Remember me" checkbox that changes nothing. | Remove the checkbox. |
| 4.1 | The second step starts as optional for admins. | Becomes required one week after it ships. |
| 5.10 | These controls are still in Settings. | Move them to their own page before Google sign-in is added. |

---

## Changelog

| Date | Change |
| :-- | :-- |
| 2027-01-01 | Moved sign-in, connected accounts, and account deletion from Settings to their own page, Authentication & Accounts (§5). |
| 2027-01-01 | Added signing in, Google, passkeys, the second step, losing a device, and connected apps (§2–§7). Every account needs an email address (§1.7). |
| 2026-12-30 | Created with the requirements for creating an account. |
