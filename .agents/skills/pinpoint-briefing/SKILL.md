---
name: pinpoint-briefing
description: >-
  Run a full project health review at session start or on demand — answers "what
  should I work on?" before the orchestrator answers "how do I work on it?".
  Sweeps six surfaces in parallel: open PRs / worktrees / ready beads /
  Dependabot alerts, `pnpm audit`, the last CI runs on main, GitHub issues filed
  in the last five days, open security-review beads, and the `human` decision
  queue (plus `nightly-report` beads from a failed weekly triage run). Carries the two audit-reading
  decisions a wrong reading turns into a phantom finding: why a stale local main
  makes `pnpm audit` report already-patched CVEs as regressions, and why `pnpm
  outdated` is deliberately never run (Dependabot's soak time is the supply-chain
  protection). Use when starting a new session, when the user asks for a
  briefing, when main's CI or a new issue needs triage, or before deciding what
  to pick up next. The weekly maintenance pass is `pinpoint-chores`, not this.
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

Launch these six groups simultaneously:

### Group A: Orchestration Baseline

```bash
gh pr list --state open --limit 50 --json number,title,isDraft,mergeable,mergeStateStatus,statusCheckRollup,updatedAt
python3 scripts/worktree_reap.py
bd ready --limit 10
bd list --status=in_progress
gh api repos/advacar-dev/PinPoint/dependabot/alerts --jq '[.[] | select(.state=="open")] | length'
```

Covers: open PRs (CI + merge), the location-agnostic `worktree_reap.py` dry-run (finished worktrees, plus orphan slots and Supabase stacks), beads ready/in-progress, and open Dependabot alerts. The output template's "Open PRs" and "Worktree Health" sections are filled from this group.

**Deriving the Open PRs table (`CI | Review | Gate | Merge`) from `statusCheckRollup`:**

- For `CI Gate` and `Claude Review`, keep only GitHub Actions workflow check runs (`__typename == "CheckRun"` with a non-empty `workflowName`) so checks posted by another app under the same name never read as green.
- Deduplicate by check `name`, taking the latest run ordered by `startedAt` (falling back to `completedAt`; if multiple runs cannot be ordered, render `?`).
- **CI:** `CI Gate` (`pass` on `SUCCESS`/`NEUTRAL`, `fail` on failure/cancelled/timed-out, `pending` while queued/in-progress, `—` if absent, `?` if unreadable).
- **Review:** `Claude Review` (`pass` / `fail` / `pending` / `skipped` on drafts / `—` if absent / `?` if unreadable).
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

### Group C: Main Branch CI

```bash
gh run list --branch main --workflow CI --event push --status completed --limit 20 \
  --json status,conclusion,name,createdAt,url
```

Scope the query to the **`CI` workflow's completed `push` runs** and widen the window. Main runs one at a time (`pinpoint-pr-workflow` 5.1), so a merge burst leaves superseded runs `cancelled` — they never executed — and the old all-workflow `--limit 5` let those plus unrelated `skipped` runs crowd a real failure out of view entirely. Results come newest-first (by `createdAt`): walk them to the first run that is not `cancelled` — that is the run that actually tested main's current tip — and flag it whenever its `conclusion != "success"` (`failure`, `startup_failure`, and the like, not only `failure`). `--status completed` keeps in-progress runs (whose `conclusion` is still `null`) from being mistaken for a passing tip. If every run in the window is `cancelled`, nothing has tested main's tip yet — flag that for Tim too.

### Group D: New GitHub Issues (last 5 days)

```bash
gh issue list --state open --limit 20 \
  --json number,title,createdAt \
  --jq '[.[] | select(.createdAt > ((now - 432000) | todate))] | .[] | "#\(.number) \(.title) (\(.createdAt | split("T")[0]))"'
```

User-reported bugs and feature requests. Cross-reference with beads — flag any not yet tracked.

### Group E: Security Review Beads

The Weekly Security Review routine (an AI/human security pass over the week's PRs) files its findings as **beads labeled `security`** — one bead per finding, carrying a severity and a recommendation. High-signal work that's already tracked. List the open ones:

```bash
bd list --status=open --label=security
```

Read the severity and one-line summary of each open `security` bead. These beads stay **OPEN until the finding is addressed**, so open security beads are normal — surface them; don't treat their open state as an alarm by itself.

### Group F: Backlog Triage and the human queue

The weekly Backlog Triage routine (Mondays, 2:30 AM Central) reads a batch of open beads and gives each a verdict. It never implements anything or opens a PR. Its verdicts land on the beads themselves: a `human` flag with a question, a `Recommend closing:` comment, a priority change, or a dependency edge. The only bead it files of its own is a `nightly-report` bead when a run fails partway.

```bash
bd list --status=open,in_progress --label=nightly-report --json
bd human list --status=open --json
```

**The two status filters are spelled differently, and both matter.** `bd list` accepts the comma form, and `--status=open` alone would drop a bead the moment anyone claims it. **`bd human list` does not accept it**: `bd human list --status=open,in_progress` returns _no rows at all_ rather than erroring, so pass it the bare `--status=open`. Without any filter it includes **closed** beads, which inflates the count permanently, since resolving a bead never lowers it.

- **`nightly-report`**: a triage run that failed. The bead says where it stopped and carries `session_id:` in its notes. An empty queue is the normal state. It does not prove the routine ran; the routine's run history on claude.ai is the only record of that.
- **`human`**: the general "needs a human decision" flag. **Any agent or session sets it**, and the triage routine is one writer among many: it flags taste calls, scope questions, closes it recommends but may not perform, and beads it could not classify. Check each entry's author before saying who asked. `bd human list` is the canonical read (it shows resolution state, which `--label=human` does not); `bd human respond` / `bd human dismiss` clear it.

Neither label clears itself. A growing `human` count is the signal, so surface it even when nothing else is notable.

---

## Step 2 — Structured Briefing Output

Synthesize all gathered data into the format in [references/briefing-output.md](references/briefing-output.md).

---

## Step 3 — Propose Next Work

After the briefing, propose one specific bead to pick up (from `bd ready`, prioritized by P-level and
relation to open PRs). Reference bead ID and title. Wait for user confirmation before claiming.

---

## Relationship to Other Skills

| Skill                  | When to Use                                                   |
| ---------------------- | ------------------------------------------------------------- |
| `pinpoint-briefing`    | Start of session — situational awareness and triage           |
| `pinpoint-pr-workflow` | During & end of work — commit, CI watch, Claude Review, merge |
