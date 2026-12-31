# PinPoint Agent Context

**In a contributor's fork** (`git remote get-url origin` is not `advacar-dev/PinPoint`), read `CONTRIBUTING.md` first: it replaces this file's rules on worktrees, issue tracking, pull requests, and merging.

## 1. User & Mission

**User**: Tim (timothyfroehlich). **Project**: PinPoint, a pinball issue tracker for Austin Pinball Collective. **Phase**: Active production use by 20+ members; MVP+ polish and hardening.
**Scale**: Built for collections of 100+ machines across all eras — 1940s EMs through early solid state, DMD-era Bally/Williams, and modern Stern/JJP/Multimorphic. Never design features that assume "modern games only."
**Style**: Explain pros/cons, teach. PR reviews are AI-generated — apply critical thinking.

## 2. Critical Non-Negotiables

### 2.1 Implementation

**`docs/NON_NEGOTIABLES.md` is the canonical catalog** — every implementation rule with its `CORE-*` ID, severity, rationale, and do/don't. Read it before writing code in an unfamiliar area, and cite rules by `CORE-*` ID.

`AGENTS.md` is the portable, always-on project policy; skills hold task-specific procedures.

#### Universal implementation policy

- **Type safety (CORE-TS-007):** never use `any`, non-null `!`, or unsafe `as`; model or narrow instead. See `pinpoint-typescript` for database-typing guidance.
- **Path aliases (CORE-TS-008):** import project code with `~/`, never deep relative paths.
- **Rule of Three (CORE-ARCH-010):** do not abstract before the third real duplication unless load-bearing; reuse existing helpers first.
- **One write path (CORE-ARCH-014):** a mutation with more than one entry point (Server Action, MCP tool, cron) lives in `src/services`; entry points parse, authorize, and call it.
- **Migrations go first (CORE-ARCH-017):** an additive migration merges in its own PR before the feature's implementation; a destructive one merges in its own PR after the code that stops using the old shape is live in production (and carries the `destructive-migration` label).
- **Email privacy (CORE-SEC-007):** user emails only in admin views and the user's own settings page; everywhere else use names, "Anonymous", or roles.

### 2.2 Process rules

1. **Escape parentheses in paths**: `src/app/\(app\)/page.tsx`.
2. **Run `pnpm run check` + targeted tests locally before committing.** `pnpm run check` (~13s) is a **static** gate (types, lint, format, shell/YAML/Python linters — no unit tests, no pytest). Pair it with targeted unit/integration tests for changed code (§5 "Which tests to run"). Do **not** run full `preflight` locally on the Mac or Crabbox as a mandatory pre-PR gate — **PR CI and the Merge Queue (plus the upcoming deploy gate) are authoritative** (`pnpm run preflight` remains available as an optional fallback for risky migrations, auth, or middleware until the deploy gate lands).
3. **Don't kill processes you didn't start** — see §4 Process safety.
4. **Sync with merge, never rebase** — see §5 Branches.
5. **Root checkout is read-only.** It stays on `main`. All work — including planning docs — happens in a linked worktree.
6. **Never `--no-verify`**, never wildcard tool permissions without explicit approval. **GitHub PR & issue writes run as `timothyfroehlich-agent` via `gh` CLI** (`scripts/workflow/pr-threads.py` for review-thread replies/resolutions; `gh pr merge --auto --squash` to arm auto-merge into the merge queue); never pass `--admin` or use raw API/`merge_pull_request`/`enable_pr_auto_merge` channels. Arm auto-merge when marking a PR ready (`pinpoint-pr-workflow` Phase 3.4 & 4.1): low-risk PRs auto-merge once CI, `Claude Review`, and threads are clean; when `pinpoint-gate` holds UI or sensitive paths, request Tim's review (`pinpoint-pr-workflow` §3.5) and report the PR ready so his single native GitHub `Approve` review immediately queues and merges it.
7. **Issue tracking:** Track durable work in GitHub Issues + [Project #1](https://github.com/orgs/advacar-dev/projects/1) via `gh issue` / `gh project` as `timothyfroehlich-agent` (default to zero sub-issues; link PRs with `Fixes #N` so issues close only on merge). `advacar-dev/PinPoint` is **public** — never include unpatched security vulnerabilities, secrets, member emails/UUIDs, billing figures, or private prod logs/ops in its Issues or PRs; file sensitive security/billing/ops work in private `advacar-dev/pinpoint-ops` (`gh issue create --repo advacar-dev/pinpoint-ops`) or private GitHub Security Advisories. See `docs/agents/issue-tracker.md`.
8. **Early UI review gate (pre-E2E):** For non-trivial UI changes (new layouts, altered components, modified flows), get Tim's visual sign-off on rendered screenshots at desktop, large mobile (430px), and small mobile (320px) (`pinpoint-design-bible` §4) _before_ authoring or updating E2E tests. Enforced by `pinpoint-gate` via Tim's native GitHub `Approve` review; see `pinpoint-pr-workflow` §3.5 (for disposable presentation exploration, see §5 Prototype mode).

## 3. Agent Skills

Before working in an area covered by a skill, read `.agents/skills/<name>/SKILL.md` (or load the skill natively).

- **Domain docs:** read `docs/agents/domain.md` before exploring or changing non-mechanical product behavior (routes `CONTEXT.md`, feature specs, and ADRs). Skip for mechanical changes.
- **Issue tracker:** PinPoint tracks durable project work in GitHub Issues + [Project #1](https://github.com/orgs/advacar-dev/projects/1) (not markdown TODOs; Beads is retired). Read `docs/agents/issue-tracker.md` for issue types, Project #1 fields, low-granularity rules, and `gh` CLI write paths.

## 4. Environment

### Host prerequisites

- **`mise`** (≥ `2026.11.7`): `mise.toml` pins Node, Python, Ruff, zizmor, actionlint, and Supabase CLI; `package.json#packageManager` pins pnpm; `mise.lock` records resolved artifacts. Run `mise install --locked`. Keep project commands in `package.json#scripts` (not mise tasks). In pnpm 11+, `overrides`, `peerDependencyRules`, and package settings live in `pnpm-workspace.yaml` (never `package.json`). Keep pnpm self-switching off (`pmOnFail: ignore`): environment documents in `pnpm-lock.yaml` hide packages from GitHub's dependency graph.
- **`GNU parallel`**: provides `sem` for host-wide `heavy-run.sh` slots (`pnpm run agent-load`).
- **`pytest`**: install into the mise-selected Python (`mise exec -- python3 -m pip install -r scripts/requirements.txt`) for `pnpm run check:python`.

### Worktrees & ports

Husky's `post-checkout` hook runs `scripts/worktree_setup.py`, allocating an isolated slot (`~/.config/pinpoint/worktree-slots.json`) and generating read-only `supabase/config.toml` and `.env.local`.

- **Create**: `git worktree add --no-track -b <branch> <path> origin/main` (`--no-track` keeps `origin/main` from becoming upstream; `git push -u origin <branch>` sets it).
- **Cleanup**: `python3 scripts/worktree_cleanup.py <worktree-path>` stops the pinned Supabase project, removes its volumes, prunes the worktree, and releases its slot. Never use plain `git worktree remove` or `rm -rf`.
- **Reap after merge**: `python3 scripts/worktree_reap.py --apply --branch <branch>` (dry-run by default; requires positive proof of a clean tree at the merged head).
- **Ports & pinned `project_id`**: main uses `3000 / 54321 / 54322`; slot N uses `3000+N*10`, `54321+N*100`, `54322+N*100` (CI remaps Supabase to `24xxx`). `project_id` is pinned in `supabase/config.toml` on first setup so later checkouts don't orphan containers. Edit `supabase/config.toml.template`, never the chmod-444 generated file.

### Starting the local stack (self-service)

**Default to `pnpm run dev:lite`** for UI, page, Server Action, and query work: no Docker, no Supabase, no `.env.local`, seeded and signed in as admin on first run (`preview_start` name `next-lite`). Restart it to apply a new migration; `--reset` reseeds, `--stop` stops it, and email is printed to its log. Use the full stack below for E2E, sign-up, Discord sign-in or linking, password reset, MCP OAuth, and RLS or pooler behavior. Inside a transaction, a query through `db` instead of `tx` times out there: fix the query. Details: `scripts/README.md`.

Start what you need yourself; leave it running while work is in flight, and stop it after merge (`pinpoint-pr-workflow` Phase 5.2).

- **Backend**: `.env.local`'s `PINPOINT_SUPABASE_BACKEND` (`local` or `remote`). Read [docs/runbooks/remote-supabase.md](docs/runbooks/remote-supabase.md) before touching a `remote` stack. When Bazzite is in **game mode**, its Docker is stopped — ask Tim rather than switching it off or starting Docker there yourself.
- **Start / bootstrap**: `open -a OrbStack` if local Docker is down; `pnpm supabase:start` (isolated per worktree); fresh DB bootstrap is `pnpm supabase:start && pnpm run db:migrate`. If port collisions or stuck containers block startup, ask the user.

### Process safety

Only stop services you started in this session, by specific PID or worktree-local commands: `pnpm run dev:stop` for Next.js (never raw `kill`, which prompts and risks other worktrees) and `pnpm supabase:stop` for Supabase. Exception: after your PR merges, stop your own worktree's stack if no session is using it (`pinpoint-pr-workflow` Phase 5.2).

**Forbidden without explicit permission**: `supabase stop --all`, `pkill`/`killall` against process names, `docker stop` on containers you didn't start.

## 5. Workflow

### Key commands

Compact output by default (`:human` variants stream); compact failure logs live under `tmp/validation-logs/` (7-day expiry).

- `pnpm run check` — fast **static** gate (~13s): types (`tsc`), lint (`oxlint`), format (`format:fix`), yamllint, actionlint, ruff, shellcheck, rule-id/audit checks. **Runs no unit tests and no pytest.**
- `pnpm run check:python` — ruff + unit pytest (`scripts/tests/ -m "not integration"`, ~14s). Run after touching `scripts/` or `.claude/hooks/`. (`pnpm run test:python:all` for unit + integration.)
- `pnpm exec vitest run --project unit <path>` (or `pnpm run test <path>`, **no `--`**) — targeted unit tests.
- `pnpm run test:integration:target -- <path>` — targeted PGlite integration tests (generates `schema.sql` first; never mix unit and integration paths in a bare Vitest call).
- `pnpm run db:migrate` — apply pending Drizzle migrations locally.
- `node scripts/query-readonly.mjs "<sql>"` — query DB via `pinpoint_readonly` (`POSTGRES_URL_READONLY`, no writes); pass `--prod` or `--local` when both URLs are in `.env.local`.
- `python3 scripts/workflow/pr-watch.py <PR> --phase ci|queue --expected-head <SHA>` — background PR/merge-queue watcher returning one JSON verdict (exit `0` passed/merged, `1` act, `2` undetermined). Never hand-roll a polling loop.
- `pnpm run dev:lite` — the site with no Docker or Supabase stack (§4 "Starting the local stack"); `--port N`, `--reset`, `--stop`.
- `pnpm run dev:status` — worktree-port-aware Next.js / Supabase / Postgres health check (use instead of ad-hoc `curl`).
- `pnpm run dev:stop` — stop this worktree's Next.js server and children safely (use instead of `kill`).
- `pnpm run clean:next` — delete worktree `.next` cache after stopping the dev server (use instead of `rm -rf .next`).
- `pnpm run agent-load` — inspect macOS `heavy-run.sh` slot holders (1 heavy slot, 2 dev slots; exits 75 after 5m wait — offload heavy runs to Crabbox or CI rather than retrying).

### Prototype mode (rapid iteration)

Only when the user explicitly asks for "prototype mode" / "rapid iteration" / "just explore" **for UI/UX work**, load `pinpoint-prototype-mode`. Scoped strictly to **presentation only** — never backend, data layer, auth, permissions, or migrations. Full rigor is the default; never self-elect.

### Which tests to run

1. **Docs, hooks, config, non-source** → `pnpm run check` (~13s), plus `pnpm run check:python` if touching `scripts/` or `.claude/hooks/`.
2. **Pure logic / utils / UI components** → `pnpm run check` + targeted unit tests (`pnpm exec vitest run --project unit <path>`). For non-trivial UI changes, **stop for Early UI Review** before authoring/running E2E specs.
3. **DB queries / Server Actions / permissions / schema & migrations** → `pnpm run check` + targeted PGlite integration tests (`pnpm run test:integration:target -- <path>`), plus `pnpm run db:migrate` locally for schema/migration changes.
4. **Auth / permissions / middleware & targeted E2E** → targeted E2E/smoke specs (`pnpm exec playwright test e2e/path/file.spec.ts --project=chromium`, ~15–30s) or let CI cover them. **Never** invoke `pnpm exec playwright test` with no spec path — it runs every spec in one process and cross-contaminates seed state.
5. **Heavy suites & final pre-review** → do **not** run mandatory local `preflight`, full E2E sweeps, or full DB-reset suites on the Mac/Crabbox before opening a PR. Push and let **PR CI and the Merge Queue** (plus the upcoming deploy gate) run authoritative full validation; `pnpm run preflight` remains available as an optional fallback for risky migrations/auth/middleware until the deploy gate lands, and Crabbox is available when reproducing/debugging a heavy failure.

Report flaky tests; don't retry in a loop.

### Reproducing CI failures locally

Try reproducing targeted failures locally first — seconds vs minutes, full devtools. If a single E2E test fails with missing fixtures, run the whole spec file (blocks may share `beforeAll` state).

### Branches

- **Create inside a worktree**: `git checkout -b <type>/<name> && git push -u origin <type>/<name>`. Verify `git branch -vv` tracks `[origin/<branch>]`, not `[origin/main]`. Never push to `main`.
- **Sync with merge, never rebase**: `git fetch origin && git merge origin/main`. Rebasing rewrites SHAs and triggers force-push blocks.

### CI

- **Check conflicts first**: `gh pr view <PR> --json mergeable,mergeStateStatus`. `DIRTY`/`CONFLICTING` skips CI until resolved.
- **Merge gates** (ruleset `6326455`): required checks (`CI Gate`, `Claude Review`, `pinpoint-gate`), all review threads resolved, and merging through the **merge queue** (`gh pr merge <PR> --auto --squash`). A branch behind `main` needs no update unless conflicting; merge `origin/main` locally (never `--rebase`).
- **Bazzite runner**: merge-queue and same-repo runs may route to `bazzite-*` runners; re-runs fall back to `ubuntu-latest`; game mode takes Bazzite out of CI (`scripts/bazzite-runner/README.md`).

### Migration conflicts

Never resolve `drizzle/meta` conflicts manually — hand edits corrupt the `prevId` chain. Follow the regenerate-don't-edit protocol in `pinpoint-deployment`.

### Getting a PR reviewed

Open every agent-created PR as a **draft** (`gh pr create --draft`, running as `timothyfroehlich-agent`). For UI-touching PRs, show Tim screenshots while still a draft before E2E work (`pinpoint-pr-workflow` §3.5), then mark ready (`gh pr ready <PR>`) and arm auto-merge (`gh pr merge <PR> --auto --squash`). `pinpoint-gate` holds UI and sensitive-path PRs until Tim submits a native GitHub `Approve` review; request his review once CI, `Claude Review`, and threads are clean (`pinpoint-pr-workflow` §3.5).

The required reviewer is **`Claude Review`** (`.github/workflows/claude-review.yaml`), which runs when marked ready and incrementally on every subsequent push (`/claude-review` re-runs on the current head). It skips fork PRs, which an agent reviews before Tim approves (`pinpoint-pr-workflow` Phase 3.4). Adjudicate every finding and resolve every thread. Local `/code-review` is optional. Full flow: `pinpoint-pr-workflow` Phase 3 and `docs/feature-specs/pr-lifecycle-monitoring.md`.

### The `ownerless` label

Unattended bots (scheduled cloud routines, Dependabot, Renovate) apply `ownerless` to PRs/issues with no owning session. Interactive sessions **never** add it to their own work. Adopting one from `gh pr list --label ownerless` means taking full review lifecycle ownership and removing the label (`gh pr edit <n> --remove-label ownerless`). Details: `pinpoint-pr-workflow` Phase 2.

### Handing a PR over to merge

Arm auto-merge (`gh pr merge <PR> --auto --squash`) when marking a PR ready (`pinpoint-pr-workflow` Phase 4.1). Low-risk PRs enqueue and squash-merge automatically once CI, `Claude Review`, and every thread are clean; for PRs held by `pinpoint-gate`, request Tim's review and report the PR ready with its URL, `gh pr checks <PR> --required` output, and risk/UI summary so his native GitHub `Approve` review triggers the merge. After merge, reap the worktree (`python3 scripts/worktree_reap.py --apply --branch <branch>`) and run `pinpoint-pr-workflow` Phase 5 cleanup.

### Review comments

Canonical rubric: `REVIEW.md` at the repo root. For every review comment (Tim, Claude Review, or another agent): fix the code, OR decline with a one-sentence reply via `python3 scripts/workflow/pr-threads.py reply <PR> <comment-id> --body "<reply>"` and resolve the thread (`python3 scripts/workflow/pr-threads.py resolve <PRRT_...>`). Sign replies (`—Claude`, `—Antigravity`). No silent ignores.

### Superpowers lifecycle

When running the superpowers plugin lifecycle (`brainstorming → writing-plans → subagent-driven-development → finishing-a-development-branch`), load `pinpoint-superpowers-bridge` — it overrides steps that conflict with PinPoint rules (local merges, raw worktree removal, generic tests, uncapped subagents, review replies).

## 6. Working style

- **Don't make my calls for me.** Wait for Tim's answer on multi-option questions before acting, even in autonomous mode. Autonomous mode covers _operational_ calls (continuing work, tool choices, cleanup), **not** taste decisions (layout, color, copy, IA, scope tradeoffs).
- **PR lifecycle is agent-owned.** Drive PRs through CI, `pinpoint-gate` screenshots/summary, marking ready, and Claude Review thread adjudication as `timothyfroehlich-agent` via `gh` CLI and `scripts/workflow/pr-threads.py` (`pinpoint-pr-workflow`).
- **Link markdown files by absolute path** (e.g. `/Users/froeht/Code/PinPoint/docs/...`) so cmux opens them directly.
- **"Shipped" means live in production — deployed, nothing less.** Match the word to the rung: _implemented_ (code written, local checks green), _PR opened / in review_, _merged_ (on `main`), _shipped_ (live in prod).
- **Polish before shipping — no "fast follow."** Slice large work into smaller _complete_ features rather than shipping half-done work with promised follow-ups.

## 7. Deployment

- **Supabase (`pinpoint-prod`, Live, Pro):** real user data; daily backups with 7-day retention, no PITR (asserted weekly by `pnpm run chores:backups`). Local `db:reset` is OK; **prod is NEVER `db:reset` — only `db:migrate`**. Prod-mutating Supabase surfaces are gated (`CORE-SEC-010`).
- **Pooler connection (`:6543`):** app and scripts use `POSTGRES_URL` (Supavisor transaction pooler, IPv4) with **`prepare: false`** and **`max_pipeline: 1`** on every porsager client (`src/server/db/index.ts`, `scripts/lib/pg-client.mjs`). **Never reintroduce `prepare: true` or remove `max_pipeline: 1` on `:6543`.** Full endpoint reference and incident writeups: `pinpoint-deployment`.
- **Production deploys & migrations:** promotion order, stuck-migration recovery (`scripts/mark-migration-applied.ts`), and env-var footguns live in `pinpoint-deployment`.
- **`pnpm audit` gate:** CI audits lockfile/workspace changes (and nightly runs on `main`) fail-closed via `pnpm audit --audit-level=high` on any actionable high/critical advisory or registry failure (`docs/feature-specs/release-pipeline.md` §2.3, `pinpoint-deployment`).

## 8. Documentation

Actionable, "what" and "how" only; skills carry deep dives.

- **Canonical specs (`pinpoint-design-bible`)** are authoritative: edit them in place when UI behavior changes — no divergence notes or "TODO: spec out of date" disclaimers. Leave dated records in `docs/superpowers/specs/` alone.
- **Feature specs (`docs/feature-specs/`, `spec-driven-development` skill):** when code changes covered behavior, the **same PR** updates the spec or adds a divergence row — never neither. Keep each prose paragraph, concept bullet, numbered requirement, divergence row, and changelog row on **one physical line**. Edits to actual requirements require Tim approving the exact diff first (Prettier-only normalization and divergence-table maintenance do not).

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
