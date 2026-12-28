# Contributing to PinPoint

PinPoint takes changes from invited contributors only. If you have not been invited, please don't open a pull request.

This file is written for a contributor's coding agent and meant to be readable by the contributor too. "Tim" is [@timothyfroehlich](https://github.com/timothyfroehlich), who runs the project and approves every change.

> **Not live yet:** until [advacar-dev/PinPoint#2804](https://github.com/advacar-dev/PinPoint/pull/2804) merges, CI and Claude Review fail on every pull request from a fork, whatever it changes. Section 6 describes how it works after that. Remove this note when it merges.

## 1. Agree on the change

Settle what the change is with Tim before writing code. One pull request does one thing; if the work grows a second purpose, that is a second pull request.

> **Tim to decide:** where agreed work is listed. Suggested: [GitHub Issues](https://github.com/advacar-dev/PinPoint/issues), one per change. Until then, ask Tim directly.

## 2. Fork and branch

Install the [GitHub CLI](https://cli.github.com/), sign in with `gh auth login`, then:

```bash
gh repo fork advacar-dev/PinPoint --clone
cd PinPoint
```

`origin` is now your fork and `upstream` is the main repository. Follow the [README](README.md#see-the-site) from `mise trust` onward to see the site, then its "Set Up the Checks" section.

Start every change from the latest code:

```bash
git fetch upstream
git switch --no-track -c fix/short-name upstream/main
pnpm install
```

Your fork's own `main` is never used, so it does not matter if it falls behind. To bring new work from the main repository into a branch you are already on:

```bash
git fetch upstream
git merge upstream/main
pnpm install
```

## 3. Make the change

- Read `docs/NON_NEGOTIABLES.md`, and the skill under `.agents/skills/` for the area: `pinpoint-ui`, `pinpoint-design-bible`, `pinpoint-typescript`, `pinpoint-security`, or `pinpoint-testing`.
- If a file in `docs/feature-specs/` covers the behavior, it says what the feature must do. When the change disagrees with it, stop and ask Tim.
- Look at the result in the running site (`pnpm run dev:lite`), not only at the code.
- A bug fix comes with a test that fails without the fix. New logic comes with tests.
- Use the sample data. Never commit or post real people's details, passwords, or keys.

### Ask Tim before you change

- The database: `src/server/db/`, `drizzle/`, `supabase/`
- Sign-in, permissions, or security: `src/proxy.ts`, `src/lib/auth/`, `src/lib/permissions/`, `src/lib/supabase/`
- Dependencies or tool versions: `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `mise.toml`
- CI, deployment, or repository settings: `.github/`, `.husky/`, `vercel.json`, `next.config.ts`
- The rules themselves: `AGENTS.md`, `CONTRIBUTING.md`, `REVIEW.md`, `docs/NON_NEGOTIABLES.md`, `docs/feature-specs/`, `.agents/`

## 4. Check it

| When                                                   | Run                                          |
| :----------------------------------------------------- | :------------------------------------------- |
| Every change                                           | `pnpm run check`                             |
| Code with unit tests                                   | `pnpm run test <path>`                       |
| Database queries, Server Actions, or permission checks | `pnpm run test:integration:target -- <path>` |
| Anything in `scripts/`                                 | `pnpm run check:python`                      |

`pnpm run check` also fixes formatting, so commit what it changed. CI runs the full test suites, including the browser tests; you don't need them locally.

Each commit runs the type and format checks, and needs `pnpm` on the path. If a commit fails with `pnpm: command not found`, use `mise exec -- git commit`.

## 5. Open the pull request

The contributor reads the whole diff first and can explain it. Then push the branch and open a draft:

```bash
git push -u origin HEAD
gh pr create --repo advacar-dev/PinPoint --draft
```

- **Title:** `fix(machines): keep the filter after going back`. The type is `feat`, `fix`, `docs`, `refactor`, `test`, or `chore`; the word in brackets is the area. It becomes the commit message on `main`.
- **Description:**
  - what changes for the people using PinPoint, and why
  - how you checked it: the commands you ran and what you looked at in the site
  - anything you are unsure of or did not test
- **Screenshots**, when anything visible changes: before and after, at 1440×900, 430×932, and 320×568. The contributor adds them by dragging the images into the description on GitHub.

Mark it ready for review when it is finished and the checks in section 4 pass.

## 6. Review and merge

1. **CI starts when Tim approves the run.** Until then its checks show as waiting; nothing is broken. A later push can need that approval again, so push finished work rather than every small step.
2. **If CI fails,** read the failing job's log, fix the cause, and push. If the failure has nothing to do with your change, say so in a comment.
3. **One of Tim's agents reviews the change,** and Tim may comment too. Claude Review is skipped on forks.
4. **Answer every comment:** fix it, or reply with the reason you didn't. Then resolve the conversation, because an open one blocks the merge. A review comment can be wrong; say why if you think it is.
5. **Add new commits** when you update the branch. Don't rebase or force-push, so reviewers can see what changed.
6. **Tim approves and merges.** The approval covers the exact commit Tim looked at, so any push after it needs a new one.

## Reading AGENTS.md from a fork

`AGENTS.md` mixes rules for the code with the setup Tim's own agents use. Its code, testing, and documentation rules apply to you. Where it covers worktrees, the root checkout, issue tracking, other machines, GitHub tools, review requests, or merging, follow this file instead. Ids like `PP-1234` in comments and docs point to Tim's private tracker; skip them.
