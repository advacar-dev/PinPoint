---
name: pinpoint-superpowers-bridge
description: >-
  PinPoint overrides for the superpowers plugin lifecycle and GitHub Issues
  tracking. Use whenever running superpowers in PinPoint.
---

# PinPoint × Superpowers Bridge

The superpowers plugin (`brainstorming → writing-plans → subagent-driven-development → finishing-a-development-branch`) is a general-purpose lifecycle. Its skills live in an unwritable plugin cache, so PinPoint cannot edit them. This skill is the **project-side shim**: it says which superpowers steps to follow verbatim, which to override, and how the lifecycle's artifacts map onto **GitHub Issues + Project #1** (`docs/agents/issue-tracker.md`).

**Precedence:** PinPoint rules (`AGENTS.md` / `CLAUDE.md`) and this skill override superpowers steps wherever they conflict. Everything not called out here, follow the superpowers skill as written.

**Load this whenever** you invoke any superpowers lifecycle skill inside PinPoint.

---

## 1. Plans & issue tracking — low-granularity GitHub Issues, plans out of git

Superpowers specs and plans are **working documents** (decision 2026-08-16): draft them in the session scratchpad, not the repo tree — the superpowers default `docs/superpowers/` locations are retired for new files (the ones committed earlier stay as historical records). Durable _requirements_ go in `docs/feature-specs/` (`spec-driven-development` skill), never in a superpowers doc. Durable _work tracking_ lives in **GitHub Issues + [Project #1](https://github.com/orgs/advacar-dev/projects/1)** via **`github-pinpoint` MCP**:

| Surface                    | Holds                                                                                      | Example                                                             |
| :------------------------- | :----------------------------------------------------------------------------------------- | :------------------------------------------------------------------ |
| Issue `type`               | Org Issue Type (`Feature`, `Bug`, or `Task`; never add issue labels)                       | `type: "Feature"`                                                   |
| Issue `body`               | 1-line summary, **Spec:** path (when applicable), **Acceptance:** criteria, concise design | `**Spec:** docs/feature-specs/pinballmap.md` + distilled acceptance |
| Issue comments             | Material plan updates or cross-session handoff breadcrumbs (branch, PR `#`, migration)     | `Plan updated: split migration into PR #2830 before UI PR. —Claude` |
| Scratchpad / PR checkboxes | Within-PR step-by-step execution state (never committed as repo markdown TODOs)            | `- [ ]` steps in session scratchpad or PR Test Plan                 |

**Cross-session recovery:** read the GitHub Issue (`issue_read` `get` + `get_comments` via `github-pinpoint` MCP) and any open draft PR. Never create committed markdown TODO files in the repository.

---

## 2. brainstorm → GitHub Issue wiring ("step 6.5")

`brainstorming` ends by writing a spec and handing off to `writing-plans`. Insert GitHub Issue creation/update between them:

1. **After brainstorming concludes** (its step 6–8; skip the plugin's "commit the spec" step — superpowers docs are not committed): create (or update) the top-level GitHub Issue via `github-pinpoint` MCP (`issue_write` with `type: "Feature" | "Bug" | "Task"`, no labels, signed `—Claude` / `—Antigravity` / `—Codex`) carrying distilled **Acceptance** criteria and any `docs/feature-specs/<feature>.md` pointer, and add it to Project #1 (`docs/agents/issue-tracker.md`). **Public-repo exception:** route unpatched security vulnerabilities, credential/PII exposures, or private ops work to private `advacar-dev/pinpoint-ops` (`gh issue create --repo advacar-dev/pinpoint-ops`) instead of public `github-pinpoint` MCP. If the design is substantial and durable, suggest a feature spec — Tim decides; if he says yes, it is written in the feature-spec format (`spec-driven-development` skill, diff-approved), never by promoting the superpowers doc as-is.
2. **After the plan is written** (`writing-plans`): keep the detailed step-by-step working plan in the session scratchpad and summarize the high-level approach / slice plan on the GitHub Issue (`issue_write` `method: "update"` or `add_issue_comment`).
3. **Low-granularity rule (default to zero sub-issues):** **Single-PR work must NOT spawn sub-issues** — track individual steps via scratchpad checkboxes and the PR description. Create sub-issues (`issue_write` with `parent_issue_number` or `sub_issue_write`) **only** when slices genuinely ship as separate PRs or handoffs (e.g., an additive schema migration PR landing ahead of the feature PR per `CORE-ARCH-017`).

Code work happens **in a linked worktree** — the root checkout is read-only (`AGENTS.md` §2.2.5).

---

## 3. Per-skill overrides

### `using-git-worktrees`

- PinPoint has native worktree tooling — **prefer `EnterWorktree`** (or `Agent(isolation:"worktree")`) over raw `git worktree add`. Either way the `post-checkout` hook wires ports/env/config, so when you do need a manual worktree, `git worktree add --no-track -b <branch> <path> origin/main` (`AGENTS.md` §4) is the supported fallback.

### `writing-plans`

- Write the working plan to the session scratchpad, not `docs/superpowers/plans/` — plan files don't enter the repo tree. Record the concise design summary and acceptance criteria on the GitHub Issue via `github-pinpoint` MCP (§1–§2).
- On the execution-handoff prompt, if you pick **Subagent-Driven**, first clear the scale gate below (and obey the 16 GB Mac concurrency caps in `AGENTS.md`).

### `subagent-driven-development`

- Superpowers says "never pause between tasks, dispatch a fresh subagent per task." PinPoint gates multi-agent orchestration: **before launching, state the subagent count + rough cost and get Tim's explicit yes** — including worst-case fan-out. The built-in `/code-review` workflow is the only exemption.
- Caps: ~2–4 subagents per task; **simple PRs (<5 files) ≤ 2 subagents**, and at most **2 local executors** active at once on the 16 GB Mac (never put full `pnpm run test` or `pnpm run build` in an executor brief — offload full suites via Crabbox or CI).
- After the gate clears, run SDD's fresh-subagent-per-task + between-task review as written.

### `requesting-code-review` / `receiving-code-review`

- Superpowers' reviewer-subagent is fine as an **optional local self-check**. The **authoritative** review is the required `Claude Review` CI check, which runs when the PR is marked ready and on every later push (`pinpoint-pr-workflow` Phase 3.4). A superpowers review alone does not satisfy it.
- **`requesting-code-review` does not satisfy the merge gate by itself.** Own the GitHub draft/CI/review loop via `github-pinpoint` MCP: current-head `CI Gate`, UI screenshots while still a draft (for UI paths), mark ready (`update_pull_request` with `draft: false`), adjudicate every `Claude Review` finding (fix, or decline with a signed one-sentence reply) and resolve its thread, and request Tim's review when `pinpoint-gate` holds the PR (`pinpoint-pr-workflow` Phase 3).
- **Reply to review comments via `github-pinpoint` MCP** (`add_reply_to_pull_request_comment` + `pull_request_review_write` with `method: "resolve_thread"`), **signed with your harness name** (`—Claude` / `—Antigravity` / `—Codex`, per `AGENTS.md` §5 "Review comments"). Declined comments still get a one-sentence reply — no silent ignores.

### `finishing-a-development-branch` — the biggest override

Superpowers presents a 4-option menu led by "1. Merge back to `<base>` locally". **In PinPoint that menu does not apply.** There is exactly one finish path:

- **Never merge locally or push directly to `main`.** Open a draft PR via `github-pinpoint` MCP (`create_pull_request` with `draft: true`, linking `Fixes #N` so GitHub auto-closes the issue on merge) and follow `pinpoint-pr-workflow` through CI, `pinpoint-gate` screenshots/review request, and `Claude Review` thread resolution. Without Tim's explicit merge request, report the PR ready (standing spec-PR exception in `pinpoint-pr-workflow` Phase 4.1). When enqueueing is authorized, use `github-pinpoint-mq` (`enqueue_pull_request`), never `--admin` or raw merge APIs.
- **Tests:** use PinPoint's tiered commands in **`AGENTS.md` §5 "Which tests to run"** (`pnpm run check` + targeted unit/integration tests locally; PR CI and the Merge Queue run authoritative full validation) — **not** `npm test` / bare `pytest` / mandatory local `preflight`.
- **Worktree cleanup goes through reap or cleanup scripts.** After merge, reap the merged branch's worktree with `python3 scripts/worktree_reap.py --apply --branch <branch>` (`pinpoint-pr-workflow` Phase 5.2). Any other worktree removal is destructive → wait for explicit confirmation and run `python3 scripts/worktree_cleanup.py <worktree-path>` — **never raw `git worktree remove` or `rm -rf`**.
- **"Discard" is not a routine option.** Abandoning work is a deliberate, confirmed action, not a menu pick.
- **Close issues only on merge** via `Fixes #N` / `Closes #N` — never close at commit, push, or PR-open.

---

## 4. Quick reference

| Superpowers step         | PinPoint override                                                                                    |
| :----------------------- | :--------------------------------------------------------------------------------------------------- |
| Spec written             | don't commit under `docs/superpowers/`; create/update GitHub Issue via `github-pinpoint` MCP (§2)    |
| Plan written             | keep working plan in scratchpad; default to **zero sub-issues** unless slices need separate PRs (§2) |
| Worktree create          | `EnterWorktree` / `Agent(isolation:"worktree")` or `git worktree add --no-track`                     |
| SDD dispatch             | clear the scale gate (count + cost, Tim's yes) and 16 GB Mac concurrency caps first                  |
| Code review              | `CI Gate` + `Claude Review` + `pinpoint-gate`; replies/resolutions via `github-pinpoint` MCP         |
| Finish: "merge locally"  | ❌ prohibited → draft PR (`github-pinpoint`) + merge queue (`github-pinpoint-mq` when authorized)    |
| Finish: tests            | `AGENTS.md` §5 tiered `pnpm run check` + targeted tests locally; full suites via CI / Crabbox        |
| Finish: worktree cleanup | after merge, `worktree_reap.py --apply --branch`; otherwise `worktree_cleanup.py` on confirmation    |
| Issue closing            | `Fixes #N` in PR body so GitHub auto-closes on merge (never close before merge)                      |

## Red flags — stop if you catch yourself

- About to answer "Merge back to main locally" or run `git checkout main && git merge`.
- Running `git worktree remove` / `rm -rf` on a worktree by hand.
- Dispatching subagents for SDD without stating the count and getting a yes (or asking an executor to run full `pnpm run test` / `pnpm run build` locally).
- Spawning sliver sub-issues for single-PR implementation steps instead of keeping one top-level GitHub Issue.
- Adding labels to a GitHub Issue, or committing a new markdown TODO / `docs/superpowers/` file into git.
- Closing a GitHub Issue at push or PR-open instead of letting `Fixes #N` close it on merge.
