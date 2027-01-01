# Release Pipeline — Feature Spec

**Status: draft.**

**What this document is.** The requirements for how a change moves from a pull request to the live production deployment members use: pre-merge verification, the scheduled deploy gate, migration and rollback safety, production observability and alerting, and the nightly run. No implementation detail — workflows, scripts, and infrastructure configs carry that. It describes the intended final state only; what the code does today lives solely in the Known divergences table. Each requirement is numbered for citation. When code and spec disagree, either the code is wrong or this document gets amended — never silently neither.

**Related records.** `docs/feature-specs/pr-lifecycle-monitoring.md` (`pinpoint-gate`, sensitive paths, review and auto-merge gates), `.agents/skills/pinpoint-deployment/SKILL.md`, `docs/NON_NEGOTIABLES.md` (`CORE-ARCH-017`, `CORE-SEC-007`, `CORE-SEC-010`).

---

## 1. Concepts

- **Pre-merge checks** — the verification checks CI Gate runs on a pull request's head and in the merge queue.
- **Docs-only change** — a pull request or commit range whose changed files are strictly documentation or non-executable text that cannot alter runtime behavior, builds, tests, or workflows.
- **End-to-end suite** — the single set of browser tests for PinPoint; there is no separate smoke or full suite.
- **E2E bucket** — one of a small, coarse set of folder-based path groups (~10 buckets) mapping application areas to the end-to-end test files that exercise them.
- **Affected end-to-end tests** — for a set of changed files, the end-to-end test files mapped by matching E2E buckets plus any end-to-end test file changed directly.
- **Quick browsers** — desktop Chrome and mobile Chrome, used by end-to-end runs before a merge.
- **Release browsers** — desktop Chrome, mobile Chrome, and mobile Safari, used by end-to-end runs on `main`.
- **Candidate** — a staged production build of a commit on `main` that is not yet serving live traffic.
- **Pinned commit** — the commit a single deploy gate run tests, migrates, and promotes (§3.5).
- **Promotion** — assigning a candidate to serve live production traffic.
- **Live deployment** — the deployment serving members now.
- **Rollback** — restoring an earlier deployment to serve live production traffic without reversing database migrations (§3.25).
- **Deploy gate** — the `main`-only release pipeline that tests a pinned candidate, backs up and migrates the production database when needed, promotes the candidate, and verifies live health.
- **Destructive migration** — a migration classified by static checks as destructive: dropping, renaming, or changing the type of a table or column; adding a required column with no default; making an existing column required; adding a row-rewriting default; emptying a table; adding a blocking constraint or unique index; or changing a row-level security policy (§3.12).
- **Ops service (`pinpoint-ops`)** — the private operational service running outside the public repository that hosts `pinpoint-gate`, the production log drain receiver, uptime and cron dead-man watchdogs, alert routing, and the encrypted pre-migration backup job.
- **Infrastructure failure** — a CI or deploy gate failure occurring outside the tests themselves, such as a runner, network, or package-registry fault.
- **Nightly run** — the once-a-day verification run on `main` catching external breakage when no deployable commits landed, plus synthetic scale testing where configured.
- **Alert tier** — the delivery urgency for an operational notice: **immediate** (24/7 phone alert for live-production impact) or **summary** (once-daily 8 a.m. CT digest for non-urgent failures and waiting items).

---

## 2. Pre-merge checks & merge queue

- **2.1** A docs-only pull request takes a fast static verification path (~30 seconds) and skips local database startup, application builds, integration tests, and end-to-end tests.
- **2.2** Every non-docs pull request runs static checks, dependency vulnerability auditing, unit tests, the application build, integration tests (including against a local Supabase stack), and the migration-history integrity check.
- **2.3** Dependency vulnerability auditing (`pnpm audit`) fails closed: a vulnerability finding or registry lookup failure fails the check rather than passing silently.
- **2.4** Pull requests merge through a batched merge queue (3–5 pull requests per batch), which runs the required pre-merge checks on top of `main` and the queued pull requests ahead of them.
- **2.5** An ordinary code pull request runs its affected end-to-end tests, selected from the coarse folder-based E2E buckets plus any changed end-to-end test files, on the quick browsers.
- **2.6** A pull request touching a sensitive path (`pr-lifecycle-monitoring.md` §1) or updating dependencies runs the whole end-to-end suite on the quick browsers before it merges.
- **2.7** A pull request touching the database access layer or database client dependencies runs its pre-merge end-to-end tests through a transaction pooler in transaction mode (`:6543`) so connection-pooling and pipelining regressions are caught before they reach `main`.
- **2.8** Apart from §2.5, §2.6, and §2.7, no end-to-end tests run on a pull request.
- **2.9** There is no mandatory local preflight gate before opening or marking a pull request ready; local verification relies on fast static checks and optional offloaded tests, while CI enforces the pre-merge gate.
- **2.10** A merge to `main` triggers no standalone comprehensive test workflow; the deploy gate and the nightly run test `main`.
- **2.11** Pre-merge CI runs automatically only for pull requests from a trusted PR source (`pr-lifecycle-monitoring.md` §8.35). A fork pull request runs CI only after the owner approves the run through GitHub's native "Require approval for all external contributors" setting; it gets no secrets and runs only on GitHub-hosted runners. A front-door guard job in `ci.yml`, running on `ubuntu-latest` before any `actions/checkout` or self-hosted runner dispatch, fails a same-repository pull request whose author is outside the §8.35 allowlist. `pinpoint-gate` holds external or fork pull requests in `action_required` (`untrusted_author` / `fork_pr`, `gate:owner-review`) and skips `gemini-decision-2`.

---

## 3. Deploy gate

### Running & scheduling

- **3.1** Every merge to `main` builds a staged candidate without automatically assigning live production domains, and production runs with deployment skew protection enabled so open member sessions do not break across promotions.
- **3.2** The deploy gate runs on a waking-hours schedule four times daily (9 a.m., 1 p.m., 5 p.m., and 9 p.m. CT) and on demand when explicitly triggered by the owner ("Deploy now").
- **3.3** A scheduled deploy gate run skips promotion when `main` has no commits — or only docs-only commits — since the live deployment; an owner-triggered on-demand run still builds and promotes even with no code delta, so out-of-band configuration changes can go live.
- **3.4** A repository-level deploy-freeze toggle (`DEPLOY_FREEZE`) pauses scheduled deploy gate runs (for example while the owner is away) without blocking merges to `main`; an owner-triggered on-demand run still proceeds.
- **3.5** Each deploy gate run pins the newest eligible commit on `main`, tests that commit, and promotes its candidate build; commits merged during an active run wait for the next run.
- **3.6** Only one deploy gate run executes at a time; when the pinned commit has no staged build, the gate builds it, and if that build fails, the gate promotes nothing and notifies the owner.
- **3.7** There is no separate hotfix branch train; urgent production fixes recover via rollback (§3.23–§3.26) or land on `main` and deploy via an on-demand deploy gate run.

### Isolated testing

- **3.8** The deploy gate runs the whole end-to-end suite on the release browsers against the pinned commit in an isolated non-production environment connected through a transaction pooler in transaction mode (`:6543`), never against production data.
- **3.9** A deploy gate run encountering an infrastructure failure retries once before counting as failed.
- **3.10** A mobile Safari failure blocks neither promotion nor nightly completion; it is recorded in the workflow run and reported in the next 8 a.m. CT morning summary until the owner decides Safari reliability warrants making it blocking.

### Backup, migrations & promotion

- **3.11** Production migrations reach the production database only inside the deploy gate run that promotes the commit carrying them, never during merge or during the Vercel application build.
- **3.12** Static checks run an established PostgreSQL migration linter (Squawk) and a destructive-SQL classifier over every migration; destructive migrations follow expand/contract ordering (`CORE-ARCH-017`), merging in their own pull request only after code that stops using the old shape is live in production, with no application-wide read-only maintenance window.
- **3.13** When the end-to-end suite passes and the pinned commit introduces pending migrations, the deploy gate triggers an off-GitHub pre-migration backup job in the private ops service via keyless OIDC authentication before touching production.
- **3.14** The pre-migration backup job dumps the production database using a read-only database role over a direct/session endpoint (`:5432`), encrypts the dump with a cloud KMS key, and writes it to an append-only, object-locked cloud storage bucket outside GitHub (30-day retention) with writer and restore-reader identities separated; neither backup data nor decryption keys pass through GitHub, and restore recoverability is verified on a schedule.
- **3.15** The production migration runner requires an explicit deploy-gate guard and a direct/session database endpoint (`:5432`) that supports schema changes; it refuses to run without the guard or through a transaction pooler.
- **3.16** Transactional pending migrations apply as one atomic unit; when any transactional migration fails, the database remains unchanged, the gate promotes nothing, and the owner receives an immediate alert.
- **3.17** Non-transactional idempotent DDL migrations (such as `CREATE [UNIQUE] INDEX CONCURRENTLY`, which PostgreSQL forbids inside a transaction block while Drizzle's default migrator wraps all pending migrations in one transaction; verified against `drizzle-orm` source, 2026-12-14) are explicitly carved out from the atomic transaction unit, run outside a transaction block, must be idempotent, and clean up any leftover `INVALID` indexes before retrying.
- **3.18** Production migrations enforce a short lock timeout (a few seconds) with bounded retries so migrations fail fast instead of queueing member queries, a database-enforced per-statement timeout, and an overall run time limit.
- **3.19** Production migration logs emitted to public workflow output are scrubbed to SQLSTATE codes and migration tags only, never printing raw database error details that could expose member data (`CORE-SEC-007`).
- **3.20** After migrations succeed (or when no migrations are pending), the deploy gate promotes the pinned candidate to live production; if migrations succeeded and promotion fails, the gate retries promotion and sends an immediate alert if promotion still fails.
- **3.21** Immediately after promotion, the deploy gate checks production's database health endpoint (`/api/health/db`), confirming both that the live deployment reports the promoted commit SHA and that a multi-query database probe succeeds.
- **3.22** Only the owner may promote a candidate directly without a passing deploy gate.

### Automatic rollback & pause

- **3.23** When post-promotion health verification (§3.21) fails on a safe or additive deployment, the deploy gate automatically executes an instant rollback to the prior live deployment, pauses future scheduled deploy gate runs, and sends an immediate alert to the owner.
- **3.24** The deploy gate never automatically rolls back a deployment carrying a destructive migration; destructive-migration deploys run attended during waking hours and alert the owner immediately if post-promotion verification fails.
- **3.25** A rollback restores an earlier application deployment compatible with the current database schema; database migrations never run backward.
- **3.26** If the owner executes a manual rollback outside the deploy gate, the gate detects the mismatch between the live deployment's reported commit SHA and its last promoted SHA, automatically pauses future scheduled promotions, and waits for the owner to resume them.

### Credential & security boundaries

- **3.27** Production deployment and migration credentials live strictly in `main`-only GitHub Environments and private off-GitHub secret stores, never on local machines and never accessible to pull request workflows. The one exception is the temporary database write token of an owner-approved data fix, which expires within 24 hours (`CORE-SEC-010`).
- **3.28** Outside the §3.27 exception, local agent tooling holds no production database write credentials, and local database inspection runs read-only.
- **3.29** Every rule in this spec that an agent could break is enforced mechanically by credential isolation, repository rulesets, or static checks — never by written instructions alone.
- **3.30** Repository GitHub Actions permissions enforce `Allow advacar-dev, and select non-advacar-dev, actions and reusable workflows`, allowing GitHub-authored and Marketplace verified-creator actions plus an explicit allowlist (`anthropics/claude-code-action@*`, `oven-sh/setup-bun@*`, `dorny/paths-filter@*`, `google-github-actions/auth@*`, `google-github-actions/setup-gcloud@*`, `jdx/mise-action@*`, `sethvargo/ratchet@*`, `step-security/harden-runner@*`), together with **Require actions to be pinned to a full-length commit SHA**.

---

## 4. Production observability, alerting & local triage

- **4.1** The private ops service (`pinpoint-ops`) receives Vercel production HTTP log drains outside Vercel, catching platform-level `504` timeouts and out-of-memory kills that bypass in-app error SDKs, forwarding sanitized events to Sentry, and firing burst alerts.
- **4.2** The private ops service runs external `/api/health/db` uptime checks and dead-man heartbeat monitors for all seven production scheduled crons (verified against `vercel.json`, 2026-12-14), firing an immediate alert when uptime checks fail or any cron misses its schedule.
- **4.3** Sentry's free-tier event quota is reserved strictly for real production application and platform errors; CI, deploy-gate, and nightly run history stays in GitHub Actions rather than consuming Sentry quota.
- **4.4** Operational alerts deliver primarily as a phone push and fall back automatically to email, sent through an independent provider, whenever the push fails.
- **4.5** Immediate 24/7 phone alerts fire only for live-production impact: live uptime or health failures, `504`/OOM bursts, missed production cron heartbeats, failed production migrations or promotions, post-promotion health verification failures, and automatic rollbacks.
- **4.6** Non-urgent operational notices — a red scheduled deploy gate while live production stays healthy, a failed nightly run, non-blocking mobile Safari failures, `main` remaining unpromoted for more than a day, or pull requests waiting on owner approval (including destructive migrations) — are collected into a single 8 a.m. CT morning summary and deduplicated across repeated runs while the underlying condition persists.
- **4.7** Operational alerts and production diagnostics never publish member data to the public repository, public workflow logs, or public pull requests (`CORE-SEC-007`).
- **4.8** The private ops service hands all pending unhandled production alerts to one triage session as a single batch that no other session can also claim, and that session runs on the owner's machine so alert context stays private.

---

## 5. Nightly run

- **5.1** Once per day on `main`, when no deployable commits landed since the prior run, the nightly workflow runs the whole end-to-end suite on the release browsers to catch external or time-dependent breakage.
- **5.2** Where configured, the nightly workflow runs the scale suite against a synthetic production-sized database containing no real member data.
- **5.3** A failed nightly run records its failure in GitHub Actions and appears in the next 8 a.m. CT morning summary (§4.6), never waking the owner overnight while live production stays healthy.
- **5.4** A failed nightly run blocks scheduled deploy gate promotions until a later nightly run or a deploy gate run on the same or a later commit passes; it never blocks an owner-triggered on-demand deploy gate run, and the owner or an agent may start a nightly run on demand.

---

## Known divergences

| § | Requirement | Code today | Resolution |
| :-- | :-- | :-- | :-- |
| 1, 3.8 | One end-to-end suite; the gate runs all of it on the release browsers | Separate `e2e/smoke` and `e2e/full` suites; the gate runs only `e2e/smoke`, on desktop and mobile Chrome | Undecided |
| 2.2, 2.3 | Every non-docs pull request is audited, and any vulnerability fails | The audit runs only when the lockfile or workspace file changes, and fails on high or critical findings. Script-only changes take the docs path | Undecided |
| 2.4 | 3–5 pull requests per merge queue batch | 2–5: the queue waits 5 minutes, then merges as few as 2 | Undecided |
| 2.6, 2.8 | Every sensitive path runs the whole end-to-end suite, and nothing else does | Sensitive paths outside application code (such as `.husky/` and workflow scripts) run none; ordinary code that matches no bucket runs the whole suite | Undecided |
| 3.2 | Runs at 9 a.m., 1, 5, and 9 p.m. CT | The schedule is fixed in UTC, so winter runs are an hour early | Undecided |
| 3.3, 3.4 | An on-demand run proceeds with no code delta and during a freeze | It skips both unless `force` is set. A forced run re-promotes the existing build, so a changed environment variable does not go live | Undecided |
| 3.6 | The gate builds a candidate that is missing | It waits 10 minutes for Vercel's build, then fails and alerts. The wait comes after migrations | Undecided |
| 3.9 | A run retries once after an infrastructure failure | Only the promotion call retries | Undecided |
| 3.10, 4.6, 5.3 | Nightly and mobile Safari failures reach the morning summary | The nightly workflow cannot reach the ops service, so neither is sent. Nothing reports a `main` unpromoted for over a day or pull requests waiting on approval | Undecided |
| 3.12 | Static checks run Squawk and keep destructive migrations in expand/contract order | Squawk runs only in the local `pnpm run check`, not in CI. The ordering is a written rule, and the classifier does not flag a default that rewrites rows | Undecided |
| 3.14, 4.2, 4.5 | Backup, restore verification, uptime checks, and alert urgency in the private ops service | Partly met | Tracked in the private ops repo |
| 3.16 | All transactional migrations apply as one unit | A non-transactional migration between them splits them into units that commit separately | Undecided |
| 3.19 | Logs show only SQLSTATE codes and migration tags | Logs also show schema, table, column, and constraint names, never row data | Undecided |
| 3.24, 3.25 | A destructive deployment is never rolled back automatically, and a rollback target fits the current schema | The gate does not check the hour or the target's schema. A forced re-run of the live commit reports no migrations, so a failed health check could roll back past an earlier destructive deployment | Undecided |
| 3.29 | Every rule an agent could break is enforced mechanically | The ordering in §3.12 is not | Undecided |
| 5.1 | Runs on days when no deployable commits landed | Runs every day | Undecided |
| 5.2 | Scale suite against a synthetic production-sized database | None exists | Undecided |
| 5.4 | A failed nightly run blocks scheduled promotions | The gate does not read nightly results | Undecided |

---

## Changelog

| Date | Amendment |
| :-- | :-- |
| 2027-01-01 | Amend §2.9, §3.27–§3.29, §4.4, and §4.8: remove the maintainer's personal hooks, alert path, and triage tool; add the approved data-fix exception. Rewrite Known divergences from a check of every requirement against the code. |
| 2026-12-28 | Amend §2.11: a fork pull request runs CI, without secrets and on GitHub-hosted runners, once the owner approves the run; the `ci.yml` front-door guard now covers only same-repository authors outside the allowlist. |
| 2026-12-16 | Add §2.11 (three-layer non-fork PR author allowlist across GitHub external-contributor approval, `ci.yml` `ubuntu-latest` pre-checkout guard, and `pinpoint-gate`) and §3.30 (repository GitHub Actions allowlist and full-length commit SHA pinning enforcement). |
| 2026-12-14 | Initial draft: pre-merge checks with docs-only fast path, fail-closed `pnpm audit`, merged single E2E suite, coarse folder E2E buckets, pre-merge `:6543` pooler lane for DB changes, batched merge queue, and no mandatory local preflight; waking-hours deploy gate (9a/1p/5p/9p CT + on-demand + `DEPLOY_FREEZE`) over staged Vercel builds with Skew Protection and no hotfix branch train or maintenance window (`CORE-ARCH-017` expand/contract); keyless OIDC KMS-encrypted GCS backup and hardened migration runner (timeouts, Squawk, scrubbed SQLSTATE logs, non-transactional DDL carve-out); `/api/health/db` SHA verification with automatic instant rollback + pause on safe deploys (never on destructive migrations); private `pinpoint-ops` watchdog (Vercel HTTP Log Drain, uptime + 7-cron dead-man monitors, HA -> Resend two-tier alerts) and local Mac Antigravity batch triage poller; nightly run. |
