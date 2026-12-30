# Issue Tracker

PinPoint tracks durable project work in **GitHub Issues** paired with **[PinPoint org Project #1](https://github.com/orgs/advacar-dev/projects/1)** (`advacar-dev/PinPoint` for normal product/code work, and private `advacar-dev/pinpoint-ops` for sensitive security/billing/ops work). Do not use markdown TODO files or retired Beads (`bd`) for project task tracking.

## Public-repository safety (`advacar-dev/PinPoint` is public)

- **Never file unpatched security vulnerabilities, private credentials/UUIDs, billing invoices, or personal/internal ops details in public `advacar-dev/PinPoint` Issues.**
- Route all sensitive security findings, role/backup incidents, billing baselines, and private ops work to **private `advacar-dev/pinpoint-ops` Issues** (`gh issue create --repo advacar-dev/pinpoint-ops`, which can also join org Project #1) or **private GitHub Security Advisories**.

## Structure & fields

- **Org Issue Types:** `Task`, `Bug`, `Feature` (set via `type` on `github-pinpoint` `issue_write`; query valid org types with `list_issue_types`).
- **Project #1 fields:**
  - **`Status`:** `Backlog`, `Ready`, `In Progress`, `In Review`, `Done`
  - **`Priority`:** `P0` (critical), `P1` (high), `P2` (medium), `P3` (low/backlog)
- **Labels:** Do **not** add or use GitHub issue labels.
  - **Single exception (`ownerless`):** Unattended automations (scheduled cloud routines, Dependabot, Renovate) apply `ownerless` to issues and PRs they open because no interactive session owns their lifecycle. An interactive session **never** adds `ownerless`; when adopting an `ownerless` issue from `gh issue list --label ownerless`, remove the label immediately (`issue_write` `method: "update"` preserving any other labels, or `gh issue edit <N> --remove-label ownerless`).

## Low-granularity rule (default to zero sub-issues)

Keep the issue tracker high-signal and coarse-grained:

- **Top-level issues** represent real bugs, user-visible features, or meaningful engineering initiatives.
- **Default to zero sub-issues.** Interactive sessions break down single-PR implementation steps internally (in-turn checklists, scratchpad plans, or PR descriptions) rather than spawning per-step sliver issues.
- **When sub-issues are earned:** Create a sub-issue (`issue_write` with `parent_issue_number` or `sub_issue_write`) **only** when a slice genuinely requires an independent PR, separate assignment, or explicit cross-session handoff — for example, an additive schema migration PR landing ahead of its feature PR (`CORE-ARCH-017`), a multi-lane test-pruning campaign where each lane ships as its own PR, or a slice owned separately by a collaborator.

## Tooling & write paths

Perform `advacar-dev/PinPoint` issue and comment writes through **`github-pinpoint` MCP** (`pinpoint-agent[bot]`) so Tim's personal GitHub account stays reserved for human actions:

- **Read & list issues (`github-pinpoint` MCP or read-only `gh`):**
  - `list_issues`, `issue_read` (`get`, `get_comments`, `get_sub_issues`, `get_labels`), `list_issue_types`
  - Read-only CLI inspection: `gh issue list`, `gh issue view <N>` (and `--repo advacar-dev/pinpoint-ops` for private ops issues)
- **Create & update `advacar-dev/PinPoint` issues/comments (`github-pinpoint` MCP):**
  - Create/update issue: `issue_write(method: "create" | "update", owner: "advacar-dev", repo: "PinPoint", type: "Task" | "Bug" | "Feature", ...)`
  - Manage sub-issues (when earned): `issue_write(..., parent_issue_number: <N>)` or `sub_issue_write(method: "add" | "remove" | "reprioritize", ...)`
  - Post/edit comments: `add_issue_comment`, `update_issue_comment`
- **Private `advacar-dev/pinpoint-ops` issues (`gh issue`):**
  - Because `github-pinpoint` MCP is scoped to `advacar-dev/PinPoint`, manage private ops/security/chores issues via `gh issue create|edit|comment|close --repo advacar-dev/pinpoint-ops`.
- **Blocking dependencies (`gh issue`):**
  - Record issue-to-issue blocking edges via `gh issue` (`--blocked-by` / `--blocking`) when sequencing independent PRs/issues.
- **Project #1 board state (`gh project`):**
  - Inspect board items: `gh project item-list 1 --owner advacar-dev --format json`
  - Add an issue to Project #1: `gh project item-add 1 --owner advacar-dev --url <issue-url>`
  - Update `Status` or `Priority`: `gh project item-edit --id <item-id> --project-id <project-id> --field-id <field-id> --single-select-option-id <option-id>` (discover field/option IDs via `gh project field-list 1 --owner advacar-dev --format json`; requires `project` token scope).

## Formatting & attribution

- **Lead with a 1-line summary** stating why the issue exists or what the comment records.
- **Use short bullets with bold labels** (`**Context:**`, `**Acceptance:**`, `**Scope:**`, `**Verification:**`) instead of walls of prose.
- **Sign every issue description and comment** on its final line with your harness name: `—Claude`, `—Antigravity`, or `—Codex`.

## Closing timing

- **Close on merge via PR link:** Include `Fixes #N` or `Closes #N` in the PR description (`pinpoint-pr-workflow` Phase 2) so GitHub closes the issue automatically when the PR merges to `main`.
- **Never close early:** Never close a code-tied issue upon committing, pushing, or opening a draft/ready PR. If an issue is resolved without a new PR (already fixed on `main`, duplicate, or `not_planned`), explain why in a signed comment before closing via `issue_write`.

## Standing operational issues

Two permanent open issues hold operational state and are **never closed** during normal work:

- **[`advacar-dev/pinpoint-ops#7` (`Weekly Chores`, private)](https://github.com/advacar-dev/pinpoint-ops/issues/7)** — holds the `<!-- chores-state:start -->` (`next_due`, `state`) block read by `.claude/hooks/session-start-chores-nag.sh`, plus weekly chores run summaries and private monthly cost baselines (`.agents/skills/pinpoint-chores/SKILL.md`).
- **[`advacar-dev/PinPoint#2821` (`GHA Infra-Flake Log`, public)](https://github.com/advacar-dev/PinPoint/issues/2821)** — holds the bounded CI infra-flake signature ledger in its body and raw one-line sighting comments (`docs/runbooks/gha-flake-log.md`).

## Issues or PRs that introduce a shared helper

An issue or PR that introduces a shared helper for gradual adoption (a few pilot call sites now, the rest later) delivers, in its acceptance criteria:

- a pointer to the helper in its owning skill under `.agents/skills/`, and
- either a ratchet test (the count of call sites still bypassing the helper only goes down) or a follow-up GitHub Issue that migrates the remaining call sites.

The case: `createProtectedAction` originally shipped with pilots and neither, so no skill named it and later Server Actions kept hand-rolling their auth.
