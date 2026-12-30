---
name: pinpoint-briefing
description: >-
  Project health briefing across PRs, worktrees, GitHub Issues, Project #1,
  `pnpm audit`, and CI. Use at session start or for triage.
---

# PinPoint Session Briefing

Run this skill at the start of every session or when asked for a project status check.
Goal: answer "what's broken, what shipped, what needs attention" before picking up any work.

## How to Run

Run all data-gathering steps **in parallel** (one Bash call per logical group). Then synthesize into a structured briefing output.

**Pre-flight first**: run the Step 0 check BEFORE launching the parallel batch. The briefing reads local files (lockfile, `package.json`); if local main is stale, the audit reports rotten data without warning.

---

## Step 0 — Pre-flight check

One gate. Failing it is a stop-and-ask, not a soft warning.

### Confirm we're on a fresh main

The audit, the lockfile, and the package overrides are read from the **local** working tree. If local main is days behind, `pnpm audit` will flag CVEs that have already been patched upstream and the briefing ships a "regression" finding that's actually just stale state. (We've shipped this exact bug — a `uuid` override "regression" turned out to be a 2-day-old local checkout.)

```bash
git fetch origin main
current=$(git symbolic-ref --short HEAD 2>/dev/null || echo "DETACHED")
if [ "$current" = "main" ]; then
  git pull --ff-only origin main
fi
```

- If `current == main` → fast-forward and proceed.
- Otherwise → **STOP. Do NOT run the briefing yet.** Tell the user:

  > ⚠️ I'm on `<branch>`, not main. The briefing reads local files (`pnpm-lock.yaml`, `package.json`) and would silently report stale CVEs from before main moved on. Want me to switch to main first, or run anyway with that caveat in mind?

  Wait for an explicit answer. If they say "run anyway", state in the briefing's Security section that the audit was run from a non-main checkout and any CVE finding should be re-verified.

---

## Step 1 — Parallel Data Gathering

Launch these four groups simultaneously:

### Group A: Orchestration Baseline (PRs, Worktrees, Dependabot)

```bash
gh pr list --state open --limit 50 --json number,title,labels,isDraft,mergeable,mergeStateStatus,statusCheckRollup,updatedAt
python3 scripts/worktree_reap.py
gh api repos/advacar-dev/PinPoint/dependabot/alerts --jq '[.[] | select(.state=="open")] | length'
```

Covers: open PRs (including any `ownerless` PRs needing adoption), the location-agnostic `worktree_reap.py` dry-run (finished worktrees, plus orphan slots and Supabase stacks), and open Dependabot alerts. The output template's "Open PRs" and "Worktree Health" sections are filled from this group.

**Deriving the Open PRs table (`CI | Review | Gate | Merge`) from `statusCheckRollup`:**

- For `CI Gate` and `Claude Review`, keep only GitHub Actions workflow check runs (`__typename == "CheckRun"` with a non-empty `workflowName`) so checks posted by another app under the same name never read as green.
- Deduplicate by check `name`, taking the latest run ordered by `startedAt` (falling back to `completedAt`; if multiple runs cannot be ordered, render `?`).
- **CI:** `CI Gate` (`pass` on `SUCCESS`/`NEUTRAL`, `fail` on failure/cancelled/timed-out, `pending` while queued/in-progress, `—` if absent, `?` if unreadable).
- **Review:** `Claude Review` (`pass` / `fail` / `pending` / `skipped` on drafts and fork PRs / `—` if absent / `?` if unreadable).
- **Gate:** `pinpoint-gate` — a GitHub App `CheckRun` (not a workflow run; `workflowName` is empty, posted by the `pinpoint-gate` GitHub App, App ID `6222729`): `pass` on `SUCCESS`, `waiting` on `ACTION_REQUIRED`, `fail` on failure/cancelled/timed-out, `pending` while queued/in-progress, `—` if absent, `?` if unreadable.
- **Merge:** from `mergeable` + `mergeStateStatus` (`DRAFT` if `isDraft`; otherwise `CLEAN`, `BLOCKED`, `BEHIND`, `CONFLICTING`/`DIRTY`, or `?` if `UNKNOWN`/missing).
- **Fail closed:** if `statusCheckRollup` is missing, malformed, or truncated (or `gh pr list` hits its `--limit`), render `?` — never green — and verify specific PRs with `gh pr checks <PR> --required`.

### Group B: Security Audit

```bash
pnpm audit --audit-level=moderate 2>&1 | tail -20; true
```

`pnpm audit` catches CVEs not yet flagged by Dependabot.

**We intentionally do NOT run `pnpm outdated`.** Dependabot is our source of truth for version bumps — it has a configured soak time that protects against supply-chain compromise (e.g., a malicious release being unpublished within hours of publication). `pnpm outdated` has no such soak and always suggests the newest version, so bumping from its output would defeat the soak protection. If you find yourself wanting to suggest a bump, file it as "let Dependabot propose it" instead.

**Do not add `set -o pipefail` here.** `pnpm audit` exits non-zero whenever it finds vulnerabilities at/above `--audit-level` (normal signaling, not an error). With `pipefail`, that non-zero exit propagates through the pipe and aborts the parallel tool batch — the trailing `; true` keeps the whole line exit 0 regardless.

### Group C: Main Branch & Deploy Gate Health

```bash
gh run list --branch main --workflow "Deploy Gate" --status completed --limit 5 \
  --json workflowName,status,conclusion,name,createdAt,url
gh run list --branch main --workflow Nightly --status completed --limit 5 \
  --json workflowName,status,conclusion,name,createdAt,url
```

Check the newest completed `Deploy Gate` and `Nightly` runs on `main` (`CI` runs on `pull_request` and `merge_group` rather than `push: main`). Querying each workflow separately with `--status completed` ensures other workflows never crowd them out of the window and in-progress runs (`conclusion: null`) are not misread as failures. Walk each list newest-first (`createdAt`) to the latest non-`cancelled` run and flag any `conclusion != "success"`.

### Group D: GitHub Issues & Org Project #1 Queue

```bash
gh issue list --state open --limit 50 --json number,title,labels,assignees,createdAt,updatedAt
gh issue list --label ownerless --state open --limit 30 --json number,title,createdAt,url
gh issue list --repo advacar-dev/pinpoint-ops --state open --limit 30 --json number,title,labels,createdAt,url
gh project item-list 1 --owner advacar-dev --limit 100 --format json
```

Covers all active project work (`docs/agents/issue-tracker.md`):

- **Project #1 queue (`https://github.com/orgs/advacar-dev/projects/1`):** group open items by `Status` (`In Progress`, `Ready`, `In Review`, `Backlog`) and highlight `P0` and `P1` items first. (If `gh project item-list` fails because the active `gh` token lacks `read:project` scope, report that one-line note and fall back to `gh issue list`.)
- **`ownerless` queue:** open issues (and PRs from Group A) across `advacar-dev/PinPoint` and private `advacar-dev/pinpoint-ops` opened by unattended bots or scheduled cloud routines (Weekly Security Review, Spec Conformance, Renovate) that have no owning session yet.
- **New issues (last 5 days):** filter `createdAt` within the last 5 days so newly reported bugs and requests stand out.
- **Standing operational issues:** exclude `advacar-dev/PinPoint#2821` (`GHA Infra-Flake Log`) and private `advacar-dev/pinpoint-ops#7` (`Weekly Chores`) from feature/bug backlog counts; only flag `pinpoint-ops#7` if its `next_due` date in the `chores-state` block has passed.

---

## Step 2 — Structured Briefing Output

Synthesize all gathered data into the format in [references/briefing-output.md](references/briefing-output.md).

---

## Step 3 — Propose Next Work

After the briefing, propose one specific GitHub Issue (or `ownerless` PR/issue) to pick up — prioritized by Project #1 `Priority` (`P0`/`P1` first), `Ready` status, and relation to open PRs. Reference `#N` and title. Wait for user confirmation before adopting (`--remove-label ownerless`) or moving to `In Progress`.

---

## Relationship to Other Skills

| Skill                  | When to Use                                                   |
| ---------------------- | ------------------------------------------------------------- |
| `pinpoint-briefing`    | Start of session — situational awareness and triage           |
| `pinpoint-pr-workflow` | During & end of work — commit, CI watch, Claude Review, merge |
