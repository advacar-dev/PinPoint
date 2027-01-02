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

PinPoint takes changes from invited contributors only. If that is you, [CONTRIBUTING.md](CONTRIBUTING.md) covers how a change goes from start to merged.

### See the Site

This works on macOS and Linux. **On Windows, use [WSL](https://learn.microsoft.com/windows/wsl/install)**: the project's scripts need a Linux shell and don't run on Windows itself. Run every command inside WSL, including your coding agent's, and keep the clone in your WSL home folder, not under `/mnt/c`.

1. On Ubuntu or Debian, including in WSL, first run `sudo apt install git curl libatomic1`. Node does not start without the last one.
2. Install Git and [mise](https://mise.jdx.dev/getting-started.html) **2026.11.7 or newer**, [activate mise in your shell](https://mise.jdx.dev/getting-started.html#activate-mise), and open a new terminal. mise installs the right versions of Node, pnpm, and the other tools. The GitHub CLI (`gh`) is optional.
3. [Fork the repository](https://github.com/advacar-dev/PinPoint/fork) on GitHub, then clone your fork. Replace `<your-username>`:

   ```bash
   git clone https://github.com/<your-username>/PinPoint.git
   cd PinPoint
   git remote add upstream https://github.com/advacar-dev/PinPoint.git
   ```

   Only looking? Skip the fork and clone `https://github.com/advacar-dev/PinPoint.git`.

4. Install and start it:

   ```bash
   mise trust
   mise install --locked node pnpm
   pnpm install
   pnpm run dev:lite
   ```

5. Open the address it prints. You are signed in as a sample admin, with sample machines and issues in a database of your own. There is nothing to configure.

- **Next time**, you only need `pnpm run dev:lite`.
- **Start over with fresh data:** `pnpm run dev:lite --reset`
- **Stop it:** Ctrl-C, or `pnpm run dev:lite --stop` from another terminal
- **`pnpm: command not found`** means mise is not active in that shell. Activate it, or put `mise exec --` in front of the command.

This is enough for most work on the site.

### Set Up the Checks

Once, before your first change, install the rest of the tools and run the checks:

```bash
mise install --locked
pnpm run check
```

### Full Stack (Docker and Supabase)

You need this only for what `dev:lite` leaves out: E2E tests, Discord sign-in, password reset, and [a few others](scripts/README.md#devlite). It takes the setup above, plus:

- Docker Desktop, OrbStack, or another Docker-compatible runtime, running
- `psql`, the PostgreSQL client: `brew install libpq && brew link --force libpq` on macOS, `sudo apt install postgresql-client` on Debian or Ubuntu

```bash
pnpm run supabase:start
pnpm run db:reset
pnpm run dev
```

The first start downloads the Supabase images and writes `.env.local` with the addresses of your own stack, and `db:reset` creates the tables and sample data. Open <http://localhost:3000>. You are signed in as a sample admin. Next time, you only need `pnpm run supabase:start` and `pnpm run dev`.

### Database Changes

The schema lives in `src/server/db/schema.ts` and changes through Drizzle migrations. After editing it, create the migration:

```bash
pnpm run db:generate --name <change-name>
```

This works without a database. `dev:lite` applies new migrations when it starts. On the full stack, run `pnpm run db:migrate`. `pnpm run db:reset` wipes the full stack's data and builds it again, and `pnpm run db:studio` opens Drizzle Studio to browse it.

### Everyday Commands

| Command                                      | What it does                                  |
| :------------------------------------------- | :-------------------------------------------- |
| `pnpm run check`                             | Types, lint, and formatting; no tests         |
| `pnpm run test <path>`                       | Unit tests; without a path, all of them       |
| `pnpm run test:integration:target -- <path>` | Database tests under `src/test/integration/`  |
| `pnpm run check:python`                      | For changes to `scripts/` or `.claude/hooks/` |

These need the full stack, and the first E2E run needs `pnpm exec playwright install chromium`:

| Command                                                                     | What it does                          |
| :-------------------------------------------------------------------------- | :------------------------------------ |
| `pnpm exec playwright test e2e/smoke/navigation.spec.ts --project=chromium` | One E2E spec; resets the local data   |
| `pnpm run test:integration:supabase`                                        | Tests against the real Supabase stack |

### Where Things Are

- `AGENTS.md` – project rules for coding agents
- `docs/NON_NEGOTIABLES.md` – things you must not break
- `docs/feature-specs/` – approved requirements for individual features
- `.agents/skills/` – how we write code, by topic; `pinpoint-ui`, `pinpoint-typescript`, `pinpoint-security`, and `pinpoint-testing` are the ones you'll reach for most
- [scripts/README.md](scripts/README.md) – `dev:lite` in detail, tool versions, and the optional setup for several branches at once

---

## Deployment

PinPoint is designed to run on **Vercel + Supabase**:

1. Push your code to GitHub.
2. Import the repo into Vercel.
3. Set the environment variables in Vercel that `docs/ENV_VARS.md` lists.
4. Point the app at the production Supabase project. Automatic Vercel
   deployments are limited to `main` via `vercel.json`.

CI (`.github/workflows/ci.yml`) runs on pull requests and in the merge queue:
linters, type checks, lint, format, unit and integration tests, the application
build, and Playwright E2E tests. Docs-only changes run only the linters.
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
