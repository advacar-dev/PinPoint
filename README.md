# PinPoint: Issue Tracking for Pinball Collectives

[![CI](https://github.com/advacar-dev/PinPoint/actions/workflows/ci.yml/badge.svg)](https://github.com/advacar-dev/PinPoint/actions/workflows/ci.yml)

PinPoint is an issue tracker built for the **Austin Pinball Collective**.
It helps keep games playable by making it easy to report problems, see what’s broken, and coordinate repairs.
It is in active production use by the collective’s members.

---

## What PinPoint Is For

### For Players & Guests

- See whether a machine is **operational**, **needs service**, or **unplayable** before you drop a quarter.
- Report issues in seconds from your phone:
  - Pick a machine
  - Describe the problem
  - Choose a severity: `cosmetic`, `minor`, `major`, or `unplayable`
  - Indicate consistency: `intermittent`, `frequent`, or `constant`
  - (Optional) Provide contact info for updates

### For Operators & Techs

- See every open issue across the collection at a glance, with the worst-off machines surfaced first.
- Filter and triage by severity, status, or machine.
- Pick up issues, work through them, and record what was done so there’s a history per machine.
- Spot recurring problems and plan repair sessions around them.

### Core Concepts

- **Machine** – a specific physical game in the collection.
- **Issue** – a problem on a machine, always tied to exactly one machine.
- **Severity** – how bad it is from a player’s perspective:
  - `cosmetic` – very minor / nice-to-fix (e.g. dirty playfield, minor bulb out)
  - `minor` – small issues that do not change how the game plays
  - `major` – the game plays, but something significant is wrong (shots not registering, features disabled)
  - `unplayable` – game is effectively down (ball stuck, flippers dead)

---

## How People Use It

- Players scan a code or visit the report page to log an issue while they’re standing at the machine.
- Members log in to:
  - See their assigned issues
  - Filter and triage by severity, status, or machine
  - Work through issues and record what was done
- Operators use the dashboard to:
  - Spot unplayable machines quickly
  - Plan repair sessions
  - Keep a record of recurring problems

---

## Tech Stack (High Level)

- **Framework:** Next.js 16 (App Router, React Server Components)
- **Language:** TypeScript (strictest settings)
- **Runtime:** React 19
- **UI:** shadcn/ui + Tailwind CSS v4
- **Database:** PostgreSQL via Supabase
- **ORM:** Drizzle ORM (schema + migrations)
- **Auth:** Supabase SSR
- **Testing:** Vitest, Playwright, PGlite

---

## For Developers

If you’re changing code, **start here**:

- `AGENTS.md` – project rules, constraints, and expectations
- `docs/NON_NEGOTIABLES.md` – things you must not break
- `.agents/skills/` – how we structure code (and why); `pinpoint-ui`, `pinpoint-typescript`, `pinpoint-security`, `pinpoint-testing` are the ones you'll reach for most
- `docs/feature-specs/` – approved requirements for individual features

### Prerequisites

- [mise](https://mise.jdx.dev/) **2026.11.7+**, which installs the project's Node, Python, pnpm, Supabase CLI, and most linters
- A running Docker-compatible container runtime (Docker Desktop, OrbStack, ...) for the local Supabase stack
- `psql`, the PostgreSQL client, for seeding the local database: `brew install libpq && brew link --force libpq` on macOS, `sudo apt install postgresql-client` on Debian/Ubuntu

`pnpm run check` needs two more tools that mise does not install:
[ratchet](https://github.com/sethvargo/ratchet) and
[ripgrep](https://github.com/BurntSushi/ripgrep) (`brew install ratchet ripgrep`).
You can run the app without them.

You do not need a Supabase account: local development uses a stack on your own
machine. Do not install separate project copies of the mise-managed tools with
Corepack, npm, Homebrew, or another version manager.

### Tool Ownership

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

### Local Setup

Get the code and its tools:

```bash
git clone https://github.com/advacar-dev/PinPoint.git
cd PinPoint

mise install --locked           # Node, Python, pnpm, Supabase CLI, linters
mise exec -- python3 -m pip install -r scripts/requirements.txt   # pytest, yamllint
mise exec -- pnpm install
```

Create the local config, start the database, and fill it with sample data:

```bash
mise exec -- pnpm run setup:local      # creates .env.local and supabase/config.toml
mise exec -- pnpm run supabase:start   # the first run downloads container images
mise exec -- pnpm run db:reset         # creates the tables and sample data
```

Start the app:

```bash
mise exec -- pnpm run dev
```

Open <http://localhost:3000>. You are signed in automatically as a sample admin,
`admin@test.com`.

- With [mise activated in your shell](https://mise.jdx.dev/getting-started.html#activate-mise), you can drop the `mise exec --` prefix, as the rest of this README does. Activate it before you commit: the Git hooks call `pnpm` directly.
- If mise says the config file is not trusted, run `mise trust` in the repository.
- `setup:local` only creates files that are missing, so it is safe to run again. The values it writes work as they are; edit `.env.local` to change them. Do not copy `.env.example`, which is a reference for hosted environments.
- `pnpm run dev` does not start Supabase. If it reports that Supabase is not running, start your container runtime and run `pnpm run supabase:start`.
- `pnpm run supabase:stop` stops the database and keeps its data.
- The app uses port 3000 and Supabase uses ports 54320–54329, so only one ordinary clone can run at a time on a machine. Two clones would also share one database.

### Database Workflow (Migrations)

Schema lives in `src/server/db/schema.ts` and is managed through **Drizzle migrations**:

```bash
# After editing schema.ts
pnpm run db:generate -- --name <change-name>   # create migration
pnpm run db:migrate                            # apply migrations locally
pnpm run test:_generate-schema                 # refresh PGlite schema
```

For a full local reset (destructive – wipes app data):

```bash
pnpm run db:reset
```

This needs Supabase running and `psql` installed. It restarts Supabase, drops app tables, reapplies all migrations, regenerates the test schema, and seeds users/data.

To browse or edit the data directly, `pnpm run db:studio` opens Drizzle Studio.

### Everyday Commands

```bash
pnpm run dev          # start dev server (Supabase must be running)
pnpm run check        # static gate: typecheck + lint + format (no tests; needs ratchet and ripgrep)
pnpm run test         # unit tests (PGlite)
pnpm run test:integration           # PGlite integration tests
pnpm run test:integration:supabase  # Supabase-backed integration tests (needs pnpm supabase:start)
pnpm run check:python # ruff + pytest over scripts/ and the hooks
pnpm exec playwright install chromium   # once, before running E2E tests
pnpm exec playwright test e2e/smoke/navigation.spec.ts --project=chromium  # one E2E spec (resets local data)
pnpm run preflight    # full local CI gate before pushing
```

For the command reference and the rules behind it, see `AGENTS.md` §5; for which
tests to write where, the `pinpoint-testing` skill at
`.agents/skills/pinpoint-testing/SKILL.md`.

Dependency updates are intentionally split: Dependabot owns npm and GitHub Actions,
while hosted Renovate may propose mise tool updates only. See
`docs/runbooks/renovate-mise.md` for cooldowns, compatibility checks, hosted-app
permissions, installation, and rollback.

---

## Deployment

PinPoint is designed to run on **Vercel + Supabase**:

1. Push your code to GitHub.
2. Import the repo into Vercel.
3. Configure environment variables in Vercel to match your `.env.local`.
4. Point the app at the production Supabase project. Automatic Vercel
   deployments are limited to `main` via `vercel.json`.

CI is configured via `.github/workflows/ci.yml` and mirrors the `pnpm run preflight` pipeline.
Vercel runs `next build` (`vercel-build`) to produce staged deployments without
touching the production database; `.github/workflows/deploy-gate.yml` runs
pre-migration encrypted backups, `DEPLOY_GATE_MIGRATE=1 pnpm run migrate:production`,
Vercel Promote, health verification, and automatic Instant Rollback.

---

## Roadmap (High Level)

Short‑term focus:

- Hardening and onboarding polish for the Austin Pinball Collective’s active users
- More refined dashboards for operators
- Expanding the machine registry with OPDB integration

Future ideas:

- More advanced dashboards and views (e.g., Kanban-style)
- Parts and inventory tracking
- Additional locations and multi‑venue support

Individual feature requirements live in `docs/feature-specs/`.
