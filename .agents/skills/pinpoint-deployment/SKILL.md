---
name: pinpoint-deployment
description: >-
  PinPoint deploys, Supavisor poolers, Drizzle migrations, `pnpm audit`, and
  production data changes. Use when editing `src/server/db/**` or migrations,
  deploying, or refused production access.
---

# PinPoint Deployment

Reference for PinPoint's deployment-adjacent operational surfaces: DB connections/pooling, the day-to-day migration loop, getting the local stack to start, migration-conflict resolution, production deploys, and the pnpm audit gate.

## DB Connections

Full pooler/endpoint reference for PinPoint's Supabase Postgres setup. The one-line operational rules live in `AGENTS.md` §7 Supabase — this skill is the deep reference behind them.

### Connection string format

`postgresql://postgres.[ref]:password@aws-0-us-east-2.pooler.supabase.com:6543/postgres`

- App + scripts use `POSTGRES_URL` — the Supavisor **transaction** pooler (`…pooler.supabase.com:6543`, IPv4).
- In prod, `POSTGRES_URL_NON_POOLING` points to the IPv4 **session** pooler (`…pooler.supabase.com:5432`) — the prepared-statement-capable, IPv4-reachable endpoint that `scripts/migrate-production.ts` uses for DDL on the IPv4-only GitHub Actions deploy-gate runner (originally verified 2026-06-18 via prod build logs + DNS, PP-xhqt).
- The **direct** connection (`db.<ref>.supabase.co:5432`) is **not** what NON_POOLING points to here: it is IPv6-only (prod's IPv4 add-on is **off**, confirmed — the host has no A record), so it is unreachable from CI/preview/Vercel; the session pooler is used instead.

### Canonical endpoint reference (Supabase docs, verified 2026-06-18)

| Endpoint                    | Mode                       | IP                      | Prepared statements           | Use for                                      |
| --------------------------- | -------------------------- | ----------------------- | ----------------------------- | -------------------------------------------- |
| `…pooler.supabase.com:6543` | Supavisor **transaction**  | IPv4 (always)           | **disable** (`prepare:false`) | reads, serverless, one-shot scripts          |
| `…pooler.supabase.com:5432` | Supavisor **session**      | IPv4 (always)           | supported                     | migrations / DDL / write transactions (IPv4) |
| `db.<ref>.supabase.co:5432` | **direct**                 | IPv6 (IPv4 with add-on) | supported                     | migrations from IPv6-capable hosts           |
| `db.<ref>.supabase.co:6543` | Dedicated PgBouncer (paid) | IPv6 (IPv4 with add-on) | no                            | high-perf app traffic                        |

- The shared Supavisor pooler is **already IPv4** on both ports, free, every tier — there is nothing to "enable". The paid **IPv4 add-on** is a separate thing that makes the _direct_ connection IPv4; PinPoint does not need it (the session pooler already gives an IPv4, prepared-statement-capable endpoint).
- **Transaction pooler (`:6543`) does not support prepared statements** — set `prepare:false` (and `max_pipeline: 1`, see the pipelining hazard below) on **every** porsager client that connects there: one-shot scripts (`scripts/lib/pg-client.mjs`) **and the app runtime** (`src/server/db/index.ts`). This is the canonical Drizzle + postgres-js + Supabase serverless setting. `scripts/migrate-production.ts` also sets `prepare:false` as defense-in-depth: it normally runs over the `:5432` session pooler (prepared-statement-capable), but the option keeps it correct if it ever falls back to `:6543`, and it additionally **requires** `POSTGRES_URL_NON_POOLING` in production rather than silently falling back (PP-xhqt).

### TLS

Every porsager client passes `ssl: databaseSsl(url)` (`src/server/db/connection-security.mjs`): TLS for any host that is not loopback, whatever the URL says. postgres-js otherwise defaults to plain text. `src/server/db/pooler-options.test.ts` fails if a client drops it.

### Write/transaction hazard (resolved, PP-d8l8)

Multi-statement write transactions over the `:6543` transaction pooler with prepared statements caused **silent commit loss** in prod (the driver saw COMMIT succeed; nothing persisted — incident 2026-06-18). Root cause: the runtime client (`src/server/db/index.ts`) used postgres-js's default `prepare:true`. **Fixed by setting `prepare:false` on the runtime client** — one client-level option that covers all write transactions and standalone writes; no read/write split or session-pooler routing needed (the `:5432` session pooler is wrong for Vercel serverless — session mode exhausts connections under Fluid Compute). The app-layer read-back guard in `src/services/issues.ts` (PP-qk7s) remains as a tripwire until prod confirms the fix, then is removed in a follow-up.

**Do not reintroduce `prepare:true` on a `:6543` client.**

### Pipelining hazard (incident 2026-12-11)

Supavisor before 2.10 mishandles pipelined queries in transaction mode: it hands the server connection back at the first `ReadyForQuery` and drops or misroutes the reply to a query sent behind it. The query never settles, so the request hangs until Vercel's 300 s limit; the backend left mid-query later fails an unrelated request with `57014` (`command_tag: PARSE`); and a pipelined reply can reach a different client. Prod's Supavisor behaves like a pre-2.10 release. It hung prod pages for hours after #2733 cut the runtime pool to `max: 5`, because one page's 6–9 concurrent queries then exceeded the pool and postgres-js pipelined them.

- **Set `max_pipeline: 1` on every porsager client that can reach `:6543`** (one query in flight per connection): the runtime client, `scripts/lib/pg-client.mjs` (forced over caller options), and both migration scripts. `src/server/db/pooler-options.test.ts` fails if any of them drops it. **This needs postgres-js v4.** v3 has no safe setting: its `max_pipeline: 0` stops `sql.begin` from getting a connection, so every transaction fails with `UNSAFE_TRANSACTION`, and `max_pipeline: 1` in v3 still pipelines one query.
- The runtime client also sets `query_timeout: 7` (seconds, waiting plus running), so a silent pooler rejects with `QUERY_TIMEOUT` instead of holding a request for 300 s. It connects as `postgres`, which has no role `statement_timeout` (only the cluster's 2 min).
- Pipelining is not reproducible against a direct Postgres connection or Supavisor 2.10+. To test, enable `[db.pooler]` in `supabase/config.toml` and pin the image with `supabase/.temp/pooler-version` (`2.9.13` reproduces), and send a mix of parameterless and parameterized queries above the pool size, plus `sql.begin` transactions.

**Do not remove `max_pipeline: 1` from a `:6543` client while prod's Supavisor is older than 2.10.**

## Database Migrations (day-to-day)

PinPoint uses **Drizzle ORM** for schema definition and migrations, plus a **separately exported schema** for PGlite tests. Migrations keep production in sync; the exported snapshot keeps tests running against a known-good schema.

- **Source of truth**: `src/server/db/schema.ts`
- **Migrations folder**: `drizzle/` (generated by Drizzle Kit)
- **Test schema**: `src/test/setup/schema.sql` (gitignored; generated via `drizzle-kit export` and kept fresh via `src/test/setup/.schema.hash`)

### Commands

| Command                                | What it does                                                                   |
| :------------------------------------- | :----------------------------------------------------------------------------- |
| `pnpm run db:generate --name <change>` | Generate a migration from the current `schema.ts`; needs no database           |
| `pnpm run db:migrate`                  | Apply pending migrations to the current database                               |
| `pnpm run db:reset`                    | **DESTRUCTIVE, local only** — restart Supabase, reapply all migrations, reseed |
| `pnpm run test:_generate-schema`       | Regenerate `src/test/setup/schema.sql` for PGlite integration tests            |

- **`db:migrate`** is the daily driver locally, and is what CI/CD runs for production updates.
- **`db:reset`** is local-only, for when you want a clean slate. It wipes all local data.
- **`test:_generate-schema`** runs `scripts/ensure-test-schema.ts`, which compares the SHA-256 content hash of `src/server/db/schema.ts` against `src/test/setup/.schema.hash` (not file mtimes, which rsync preserves across hosts) and atomically regenerates `src/test/setup/schema.sql` whenever it is missing or stale.

### Rules

- **Migrations only, never `drizzle-kit push`** (CORE-ARCH-009). Generate and apply; the Supabase migration config is deliberately disabled.
- **Descriptive names** — `add-notifications-table`, not `changes2`.
- **Commit everything tracked together**: `schema.ts` and the new `drizzle/` files (`.sql`, `_snapshot.json`, and `_journal.json`). (`src/test/setup/schema.sql` and `.schema.hash` are gitignored derived artifacts.)
- **Production is `db:migrate` only.** Never `db:reset`, never `drizzle-kit push` against it. (AGENTS.md §7.)

## Migration PRs (CORE-ARCH-017)

A migration ships in its own PR, not on the feature branch. In a contributor's fork, ask Tim before starting, and follow `CONTRIBUTING.md` for the branch and the pull request in place of steps 1 and 3.

1. Branch off main once the spec settles the schema. Before generating, check open PRs for another new migration, which would take the same number.
2. Change `schema.ts`, `pnpm exec drizzle-kit generate --name <change>`, `pnpm run test:_generate-schema`, `pnpm run db:reset`. Commit `schema.ts`, the `.sql`, its snapshot, and `_journal.json` together.
3. Open the PR, mark it ready, arm auto-merge once its `Claude Review` run shows on the current head, and request Tim's review for `pinpoint-gate` (AGENTS.md §5 "Handing a PR over to merge"). The implementation branch merges main once it lands.
4. A later schema change for the same feature ships in a new migration PR (record the migration correction on the tracking GitHub Issue rather than editing an already-merged migration).

Destructive changes follow the same steps, after the PR that removes the last reader of the old shape is live.

## Local stack won't start on an SELinux host (resolved, PP-9mg0)

**Fixed by the CLI pin bump to 2.113.0 (#1837). Recorded because the symptom is unrecognizable from its error message, and the trigger was a CLI version — so an older CLI reintroduces it.**

Symptom on Fedora Atomic / SELinux-enforcing Linux hosts where `docker` is a shim over rootless Podman: `supabase start` never completes, the `supabase_db_*` container restart-loops, and the log reads

```
pgsodium_getkey.sh: /etc/postgresql-custom/pgsodium_root.key: Read-only file system
FATAL:  invalid secret key
```

Cause: **CLI 2.111.0 only**. Older CLIs wrote the pgsodium root key from _inside_ the container. 2.111.0 staged it on the host at `supabase/.temp/start-secrets/<container>/secret-0` and bind-mounted it `:ro` — with no `z`/`Z` relabel. The staged file inherits `user_home_t` from the repo, the container runs as `container_t`, so SELinux denies the `stat`. That makes `pgsodium_getkey.sh`'s `[[ ! -f "$KEY_FILE" ]]` true (`test -f` is false on `EACCES`), so it tries to _create_ the key — writing through a read-only mount. Both messages, one cause. Kong and pooler staged secrets the same way; db just failed first.

Why it is gone: 2.112.0 replaced the bind mount with `docker cp` from a short-lived temp file, and the 2.113.0 `secretFiles` doc says it is never a host bind mount (supabase/cli#6022). Verified on a Fedora Atomic (SELinux enforcing, rootless Podman) host at 2.113.0 — the stack is healthy, `supabase/.temp/start-secrets/` is never created, and no Supabase container has any host bind mount into the repo.

If it ever returns: check the CLI version first. Either bump it, or label the staging directory once — `chcon -R -t container_file_t -l s0 supabase/.temp/start-secrets` — which is enough because the directory survives a restart (the CLI removes only the per-container subdirectory) and staged files inherit the parent's label. macOS and CI have no SELinux and were never affected.

## Migration Conflicts

Never resolve `drizzle/meta` conflicts manually — the folder holds binary-like schema snapshots; manual edits corrupt the `prevId` chain.

### Protocol when meta conflicts on merge

1. Take upstream's `drizzle/meta` (theirs).
2. Delete your migration files (`.sql` + `_snapshot.json`).
3. Resolve `schema.ts` manually.
4. `pnpm db:generate` — Drizzle regenerates a fresh migration.
5. Compare the new SQL to what you deleted; confirm intent preserved.
6. `pnpm db:reset` to verify.

Before merging any migration PR: every new `.sql` has a matching `_snapshot.json`; `pnpm db:generate` reports "No schema changes".

## Production Deploys (Vercel + Deploy Gate)

Vercel's production build runs `pnpm run vercel-build` — which is `next build` only (`package.json`), never `migrate:production`. Every merge to `main` builds a **staged deployment** without automatically assigning live production domains (`autoAssignCustomDomains: false`), with **Skew Protection** enabled so open member sessions stay pinned to their build across promotions.

### Migration & promotion ownership (`.github/workflows/deploy-gate.yml`)

Production migrations and domain promotion are owned exclusively by `.github/workflows/deploy-gate.yml` (4× daily waking-hours schedule CT plus on-demand `workflow_dispatch`), never by Vercel's build step:

1. **Isolated pooler gate:** Verifies the candidate against an isolated Supavisor `:6543` transaction-pooler environment before touching production.
2. **Pre-migration backup + migration:** When pending migrations exist, triggers the off-GitHub GCP Cloud Run encrypted backup job (`pinpoint-prod-backup` via keyless OIDC, fail-closed) and then runs `DEPLOY_GATE_MIGRATE=1 pnpm run migrate:production` over the `:5432` session pooler.
3. **Promote + health check:** Calls Vercel Promote on the staged deployment for the pinned commit, then verifies `https://pinpoint.austinpinballcollective.org/api/health/db` returns HTTP 200 (`status: "ok"`) and reports the promoted commit SHA.
4. **Automatic Instant Rollback:** If post-promotion health verification fails on a safe or additive deployment, the gate automatically executes Vercel Instant Rollback to the prior live deployment and pauses future scheduled promotions. Destructive migrations are **never** auto-rolled back — they require attended `workflow_dispatch` with `allow_destructive` and alert immediately on failure.

Because `vercel-build` runs `next build` only, a failed Vercel build never mutates the production database. If a migration succeeds inside `deploy-gate.yml` and promotion subsequently fails or rolls back, production continues serving the previous deployment against the newly migrated schema (migrations never run backward), so additive migrations must stay forward-compatible with the currently live build (`CORE-ARCH-017`).

### Changing production data

Agents have read-only production access. For a data fix, or when Supabase refuses a request, stop and follow the `production-database-access` skill in the private `advacar-dev/pinpoint-ops` repo (maintainer only):

```bash
gh api repos/advacar-dev/pinpoint-ops/contents/.agents/skills/production-database-access/SKILL.md -H 'Accept: application/vnd.github.raw'
```

### Stuck migration fix

`MARK_MIGRATION_FORCE_PRODUCTION=1 POSTGRES_URL=<prod_url> tsx scripts/mark-migration-applied.ts <n>`. The token is required — the script refuses a remote target without it, and prompts once more when run in a TTY. It writes the row drizzle's migrator would (`migrationRecord` in `scripts/lib/migration-record.ts`: the file's sha256, with the journal `when` as `created_at`, so later entries still run) without running the migration's SQL, so later `db:migrate` runs skip it: verify every schema effect of that migration already exists in prod before using it. A wrong number makes prod's schema diverge from history permanently.

### Diagnosing a failed production deploy

Use the `vercel` CLI (`vercel ls`, `vercel inspect <url> --logs`) as the primary path to build logs and deployment status. If logs aren't available, infer from two signals:

- **The `buildingAt` → `ready` delta.** A very short one (~19s) means it died at **module evaluation**, not on a compile error — i.e. a top-level assertion or import-time throw, which is exactly what a missing registered env var looks like.
- **Whether the previous production deploy succeeded**, which isolates the failure to the change that just landed.

### Setting a production env var: the SENSITIVE footgun

`vercel env add <name> production` defaults to Vercel's **SENSITIVE** type, which is **write-only**: `vercel env pull` returns the literal string `[SENSITIVE]` (length 11) instead of the value, and the dashboard cannot show it either. The server still receives the real value at build and runtime, **so the app works** — while the secret is unretrievable by humans. That silently breaks any secret Tim also needs a copy of (a bearer token he has to paste into a client config, say).

Pass `--no-sensitive` for anything that must stay readable. Verify by pulling to a temp file and checking the value's **length**, then shred the file — do not print secrets. (`docs/ENV_VARS.md` notes this on `PINBALLMAP_API_TOKEN`'s entry; the rule is general.)

## Preview Deployments

Native Supabase auto-branching is **disabled** and on-demand `/preview` environments have been retired (zero preview branches, zero preview cost).

**Vercel builds only `main` automatically.** `vercel.json` sets `git.deploymentEnabled` to `{"main": true, "**": false}`, so a push to any other branch creates no Vercel deployment (build CPU minutes were most of the bill when every push built a preview, PP-ke8x). Branch patterns are minimatch globs and a branch matching any `true` rule deploys. The catch-all is `"**"`, not `"*"`, because `*` does not cross `/` and our branches are `feature/...`, `chore/...`, `dependabot/...`. To test a branch build, run it locally or temporarily add a branch rule to `git.deploymentEnabled`.

## pnpm audit gate

Per `docs/feature-specs/release-pipeline.md` §2.3, CI runs `pnpm --pm-on-fail=ignore audit --audit-level=high` **fail-closed** whenever a PR changes `pnpm-lock.yaml` or `pnpm-workspace.yaml` (and daily on `main` in `.github/workflows/nightly.yml`):

- Any actionable `high` or `critical` advisory fails the check.
- Registry or network failures retry once and then fail closed rather than passing silently.
- If a high/critical advisory is confirmed non-applicable (for example, dev-only tooling with no upstream patch yet), document and allowlist its GHSA explicitly via `auditConfig.ignoreGhsas` in `pnpm-workspace.yaml` rather than weakening the gate.

### Resolving advisories via overrides

When fixing a transitive vulnerability via an override rather than bypassing:

1. **Edit `pnpm-workspace.yaml`**: Add or bump the constraint under `overrides:` (e.g. `fast-uri: '>=3.1.7 <4'`). **Never add overrides to `package.json`** — in pnpm 11, package settings and overrides live in `pnpm-workspace.yaml`.
2. **Regenerate lockfile**: Run `pnpm install` so `pnpm-lock.yaml` resolves the patched package.
3. **Verify**:
   - Run `pnpm why <pkg>` to confirm all dependency paths resolve to the patched version.
   - Run `pnpm audit` to verify the advisory is cleared.
   - Run `pnpm run check` to verify lockfile integrity and static checks.
