# Contributing to PinPoint

PinPoint takes changes from invited contributors only. Agree on a change with Tim ([@timothyfroehlich](https://github.com/timothyfroehlich)) before writing code.

Found a security vulnerability? Do not open a public issue or pull request — report it privately per [SECURITY.md](SECURITY.md).

Found any other bug? [Open a bug report](https://github.com/advacar-dev/PinPoint/issues/new?template=bug.yml).

## Setup

Follow the [README](README.md). It has you clone your own fork as `origin` and add the main repository as `upstream`.

Already cloned the main repository? Fork it on GitHub, then point `origin` at your fork:

```bash
git remote rename origin upstream
git remote add origin https://github.com/<your-username>/PinPoint.git
```

## Making a change

Start each change from the latest `main` of the main repository:

```bash
git fetch upstream
git switch --no-track -c fix/short-name upstream/main
git push -u origin fix/short-name
```

- One change per pull request. To catch up later, run `git fetch upstream` and `git merge upstream/main`.
- Follow `docs/NON_NEGOTIABLES.md` and the matching skill in `.agents/skills/`. If a spec in `docs/feature-specs/` disagrees with your change, ask Tim.
- Bug fixes and new logic need tests.

### Ask Tim before you change

- The database: `src/server/db/`, `drizzle/`, `supabase/`
- Sign-in, permissions, or security: `src/proxy.ts`, `src/lib/auth/`, `src/lib/permissions/`, `src/lib/supabase/`
- Dependencies or tool versions: `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `mise.toml`
- CI, deployment, or repository settings: `.github/`, `.husky/`, `vercel.json`, `next.config.ts`
- The rules themselves: `AGENTS.md`, `CONTRIBUTING.md`, `REVIEW.md`, `docs/NON_NEGOTIABLES.md`, `docs/feature-specs/`, `.agents/`

## Before opening a pull request

- Run `pnpm run check` and the tests for what you changed.
- Try it in the site with `pnpm run dev:lite`.
- Read the whole diff yourself.

## Pull requests

- Title it like `fix(machines): keep the filter after going back`.
- Say what changed, why, and how you tested it. For anything visible, add screenshots at the three review viewports: desktop (`1440×900`), large mobile (`430×932`), and small mobile (`320×568`) (`node scripts/workflow/pr-screenshots.mjs`; `pinpoint-design-bible` §4).
- CI waits for Tim to approve each run.
- `Claude Review` passes on a fork's pull request without reviewing it; Tim's own agent reviews the change instead. `pinpoint-gate` shows as failing (`action_required`) until Tim approves. Both are normal; there is nothing to fix.
- Reply to or fix every review comment. Add new commits instead of force-pushing.
- Tim approves and merges. Pushing after approval needs a new approval.

## Using a coding agent

In a fork, this file replaces the rules in `AGENTS.md`, `docs/agents/`, and the skills on branches, issue tracking, pull requests, and merging. Only Tim's own agents use Project #1, `advacar-dev/pinpoint-ops`, and auto-merge. Historical `PP-1234` IDs in comments or commit messages are from a retired tracker.

When working on a feature covered by `docs/feature-specs/`, have your agent read [Tim's feature-spec skill](https://github.com/timothyfroehlich/agent-skills/blob/main/skills/spec-driven-development/SKILL.md). There is nothing to install.
