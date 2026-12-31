# Contributing to PinPoint

PinPoint takes changes from invited contributors only. Agree on a change with Tim ([@timothyfroehlich](https://github.com/timothyfroehlich)) before writing code.

Found a security vulnerability? Do not open a public issue or pull request — report it privately per [SECURITY.md](SECURITY.md).

## Setup

Fork the repo, then follow the [README](README.md) with your fork's URL.

## Making a change

- Branch from the latest `main` of `advacar-dev/PinPoint`. One change per pull request.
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
- Say what changed, why, and how you tested it. Add screenshots for anything visible.
- CI waits for Tim to approve each run.
- Reply to or fix every review comment. Add new commits instead of force-pushing.
- Tim approves and merges. Pushing after approval needs a new approval.

## Using a coding agent

`AGENTS.md` also covers Tim's own setup. In a fork, ignore its rules on worktrees, issue tracking, other machines, GitHub tools, and merging. `PP-1234` ids are from a private tracker.

When working on features covered by `docs/feature-specs/`, install the shared feature-spec skill with `gh skill install timothyfroehlich/agent-skills skills/spec-driven-development --dir ~/.agents/skills`.
