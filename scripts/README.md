# Worktree Port Management

## Overview

Worktree port allocation is handled automatically by the `post-checkout` hook.
When you run `git worktree add`, the hook detects the fresh worktree and configures it
with unique Supabase ports — no manual setup needed.

## How It Works

1. `git worktree add /path branch` creates the worktree
2. Husky's `post-checkout` hook fires → calls `scripts/worktree_setup.py`
3. A slot (1-96) is allocated from `~/.config/pinpoint/worktree-slots.json`
4. `supabase/config.toml`, `.env.local`, and `.claude/launch.json` are generated with unique ports
5. If pnpm's `node_modules/.modules.yaml` completion marker is absent, setup reads the exact Node pin from `mise.toml` and the integrity-qualified pnpm pin from `package.json`, requires the complete tuple to match the trusted main worktree, verifies both versions are already installed under mise without loading the linked-worktree config, and runs that exact pnpm with auto-install and system fallback disabled. If that install fails, setup prints a warning and still succeeds, so the worktree is kept; run `pnpm install --frozen-lockfile` in it

## Port Scheme

```
slot N → Next.js 3000+(N*10), Supabase API 54321+(N*100), DB 54322+(N*100)
```

Main worktree uses default ports (slot 0). All others get dynamically allocated slots.

## Scripts

- **`worktree_setup.py`** — Called by post-checkout hook. Allocates ports, generates configs.
- **`worktree_reap.py`** — Reclaims finished worktrees (merged PR at `HEAD`, or clean, zero commits ahead and a day old), removing them through `worktree_cleanup.py`, and the orphans of deleted ones: slot entries, and Supabase containers, networks and volumes on the local and remote daemons. Dry-run by default (exit `0`, UNKNOWN parts printed); `--apply` acts and exits `1` if a removal failed or anything was UNKNOWN; `--branch` scopes it to one worktree (the agent's post-merge step: `--apply --branch <branch>`); `--quiet` prints a one-line nudge.
- **`dev-lite/`** — `pnpm run dev:lite`: runs the site against one local process in place of the Supabase stack. No Docker, `psql`, or `.env.local` needed. See [dev:lite](#devlite).
- **`supabase-stack.sh`** — Starts, stops, and reports this worktree's Supabase stack on its local or remote backend (`pnpm supabase:start|stop|status|use`); see `docs/runbooks/remote-supabase.md`.
- **`worktree_cleanup.py`** — The complete teardown entry point for Claude, Codex, reap, and manual callers: `python3 scripts/worktree_cleanup.py <worktree-path>`. Claude uses `--claude-hook`; configure Codex cleanup as `python3 scripts/worktree_cleanup.py .`. It stops Supabase, removes volumes, removes/prunes the Git worktree, then releases the slot. Exit `0` means complete; `1` means anything else — a refusal (the main worktree, or a remote backend without `PINPOINT_REMOTE_DOCKER_HOST`), a failed removal, a missing target with residue, or unknown Docker state — and stderr says which. Never treat `1` as done.

## Tool Ownership

| Surface                                      | Authority                                                                                                                            |
| :------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------- |
| Project Node, Python, Ruff, and Supabase CLI | Exact pins in `mise.toml`; resolved artifacts in `mise.lock`                                                                         |
| pnpm executable                              | Exact version and sha512 integrity in `package.json#packageManager`, installed by mise                                               |
| Project commands                             | `package.json#scripts`; mise resolves tools but does not duplicate the task namespace                                                |
| Local `bd` and Dolt                          | User-global mise declarations in dotfiles, checked against `scripts/beads-compatibility.json` by a dotfiles test                     |
| Cloud-routine `bd` and Dolt                  | `scripts/beads-cloud-setup.sh` plus `scripts/beads-cloud-init.sh`, installing exactly the pins in `scripts/beads-compatibility.json` |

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
- **Scripts:** All scripts use `#!/usr/bin/env python3` and rely strictly on the Python standard library.
- **Dependencies:** `scripts/requirements.txt` explicitly documents `pytest==9.0.3` and `pytest-xdist==3.8.0` for parallel test execution. Install them into the selected runtime with `mise exec -- python3 -m pip install -r scripts/requirements.txt`.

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

- **Database** (`pg-bridge.ts`): PGlite behind the Postgres protocol. Every start applies pending migrations; the first also runs every step in `supabase/seed-steps.json`. Data stays in `tmp/dev-lite/` until `--reset`. `psql` and other clients can use the printed URL. `COPY … FROM STDIN` (so `\copy … from` and restoring a plain `pg_dump`) is refused; use `pg_dump --inserts`.
- **Auth and Vault** (`supabase-api.ts`): sign-in, sign-up, sessions, password change, the admin user API, and the Vault-backed RPCs. Keys are fixed and secrets are stored in plain text, so never put a real credential in it.
- **Email** (`mail-sink.ts`): printed to the console and saved as HTML under `tmp/dev-lite/mail/`.
- **Ports**: the site takes the first free port from 4000, or `--port N`; the backend picks its own.

Not supported: Discord sign-in and linking, password reset, MCP OAuth, and general Supabase REST (`.from()`) access. An unsupported call fails and is named in the console. The database is one session, so clients take turns per transaction, and a query sent outside an open transaction waits for it to finish.

`src/test/integration/dev-lite.test.ts` runs every migration and seed on this backend, so one that PGlite cannot run fails in CI.
