# Worktree Scripts

## Overview

A linked worktree gets its dependencies and its own dev-server port from the
`post-checkout` hook, and its own Supabase stack the first time
`pnpm supabase:start` runs in it.

1. `git worktree add /path branch` creates the worktree, and Husky's `post-checkout` hook calls `scripts/worktree_setup.py`
2. It picks a dev-server port (`3010`, `3020`, …), keeps it in the worktree's private Git directory, and writes `.claude/launch.json`. The main checkout and plain clones use `3000`
3. If pnpm's `node_modules/.modules.yaml` completion marker is absent, setup reads the exact Node pin from `mise.toml` and the integrity-qualified pnpm pin from `package.json`, requires the complete tuple to match the trusted main worktree, verifies both versions are already installed under mise without loading the linked-worktree config, and runs that exact pnpm with auto-install and system fallback disabled. If that install fails, setup prints a warning and still succeeds, so the worktree is kept; run `pnpm install --frozen-lockfile` in it
4. `pnpm supabase:start` creates the worktree's stack on ports the Supabase CLI picks and writes them to `.env.local`. Its addresses are replaced on every start; your own lines are kept. A new `.env.local` starts from `.env.example` plus the main checkout's own values

## Scripts

- **`worktree_setup.py`** — Called by the post-checkout hook. Installs dependencies and picks the dev-server port.
- **`worktree_reap.py`** — Reclaims finished worktrees (merged PR at `HEAD`, or clean, zero commits ahead and a day old), removing them through `worktree_cleanup.py`, and the Supabase stacks of deleted ones. Dry-run by default (exit `0`, UNKNOWN parts printed); `--apply` acts and exits `1` if a removal failed or anything was UNKNOWN; `--branch` scopes it to one worktree (the agent's post-merge step: `--apply --branch <branch>`); `--orphans-only` leaves live worktrees alone; `--quiet` prints a one-line nudge.
- **`python_tools.py`** — Runs Python with the packages in `requirements.txt`: `python3 scripts/python_tools.py -m yamllint .`. Uses the current Python if it already has the exact pins; otherwise builds a virtual environment in `node_modules/.cache/` on first use.
- **`dev-lite/`** — `pnpm run dev:lite`: runs the site against one local process in place of the Supabase stack. No Docker, `psql`, or `.env.local` needed. See [dev:lite](#devlite).
- **`supabase_stack.py`** — This checkout's Supabase stack: `pnpm supabase:start|stop|status|destroy`. One stack per checkout, kept across branch switches; `destroy` deletes it and its data. To list every checkout's: `SUPABASE_EXPERIMENTAL_STACK_ENABLED=true supabase stack list`.
- **`worktree_cleanup.py`** — The complete teardown entry point for Claude, reap, and manual callers: `python3 scripts/worktree_cleanup.py <worktree-path>`. Claude uses `--claude-hook`. It destroys the worktree's Supabase stack and data, then removes and prunes the Git worktree. Exit `0` means complete; `1` means anything else — a refusal (the main worktree, a worktree that contains another, or a stack that can't be destroyed, such as with Docker down), a failed removal, or a missing target with something left behind — and stderr says which. Never treat `1` as done.

## Tool Ownership

| Surface                                      | Authority                                                                              |
| :------------------------------------------- | :------------------------------------------------------------------------------------- |
| Project Node, Python, Ruff, and Supabase CLI | Exact pins in `mise.toml`; resolved artifacts in `mise.lock`                           |
| pnpm executable                              | Exact version and sha512 integrity in `package.json#packageManager`, installed by mise |
| Project commands                             | `package.json#scripts`; mise resolves tools but does not duplicate the task namespace  |

Vercel does not install or invoke mise. `package.json#engines` is its Node
compatibility contract, and `vercel-build` runs `next build` only to produce
staged deployments while `.github/workflows/deploy-gate.yml` owns production
backups, migrations (`migrate:production`), promotion, and rollback. The
Supabase pin in `mise.toml` owns only the CLI executable: container images,
generated worktree configuration, database lifecycle, and deployment migrations
remain with their existing owners.

Dependency updates are intentionally split: Dependabot owns npm and GitHub Actions,
while hosted Renovate may propose mise tool updates only. See
`docs/runbooks/renovate-mise.md` for cooldowns, compatibility checks, hosted-app
permissions, installation, and rollback.

## Python Toolchain & Testing

- **Runtime:** Python and Ruff use the exact pins in `mise.toml`, with artifacts locked in `mise.lock`.
- **Scripts:** Python scripts use `#!/usr/bin/env python3` and rely on the standard library, except where they need a package from `scripts/requirements.txt` (`check_skill_frontmatter.py` needs PyYAML).
- **Dependencies:** `scripts/requirements.txt` pins pytest, pytest-xdist, PyYAML, and yamllint. `python_tools.py` provides them.

- **Checks:** `pnpm run check:python` runs `ruff check`, `ruff format --check`, and fast unit tests (`pytest scripts/tests/ -m "not integration"`).
- **Full suite:** `pnpm run test:python:all` runs the complete unit and integration test suite (`pytest scripts/tests/`).

```bash
# Run fast script and hook unit tests (~14s)
pnpm run check:python

# Run the full test suite (unit + integration)
pnpm run test:python:all

# Or run pytest directly with the repository's compact defaults
python3 -m pytest scripts/tests/
```

The default traceback policy does not serialize local variables because tests may
retain environment credentials. For deep local debugging only, first sanitize the
environment, then explicitly opt in with
`python3 -m pytest -vv --showlocals -s <test>`. Never use that override in CI or
agent-visible logs.

## dev:lite

`pnpm run dev:lite` starts Next.js and a small backend in one command. The app code is unchanged; it only receives different connection settings, which win over `.env.local`.

- **Database** (`pg-bridge.ts`): PGlite behind the Postgres protocol. Every start applies pending migrations; the first also runs every step in `supabase/seed-steps.json`. Data stays in `tmp/dev-lite/` until `--reset`. `psql` and other clients can use the printed URL; with postgres.js, add `?fetch_types=false`, as the app's own URL does, or its first `citext` value inside a transaction hangs. `COPY … FROM STDIN` (so `\copy … from` and restoring a plain `pg_dump`) is refused; use `pg_dump --inserts`.
- **Auth and Vault** (`supabase-api.ts`): sign-in, sessions, password change, the admin user API, and the Vault-backed RPCs. Keys are fixed and secrets are stored in plain text, so never put a real credential in it.
- **Email** (`mail-sink.ts`): printed to the console and saved as HTML under `tmp/dev-lite/mail/`.
- **Ports**: the site takes the first free port from 4000, or `--port N`; the backend picks its own.

Not supported: sign-up, Google and Discord sign-in and linking, password reset, MCP OAuth, and general Supabase REST (`.from()`) access. An unsupported call fails and is named in the console. Google's and Discord's buttons show as they do in production, and choosing one returns with an error message. The database is one session, so clients take turns per transaction, and a query sent outside an open transaction waits for it to finish.

`src/test/integration/dev-lite.test.ts` runs every migration and seed on this backend, so one that PGlite cannot run fails in CI.
