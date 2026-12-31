# GHA infra-flake log + weekly triage

## Overview

Multiple sessions hit GitHub Actions **infrastructure** flakes — runner losses, `pnpm install` network timeouts, action/browser download 5xx, or Supabase container-start failures that exhaust the retry loop. If every session just reruns and moves on without recording the failure, we cannot tell a one-off blip from a systemic problem worth fixing.

This runbook governs:

1. **Log-time sightings** appended by agents whenever they classify a CI failure as GitHub Actions / runner / network infrastructure.
2. **Weekly chores triage** (`.agents/skills/pinpoint-chores/SKILL.md` item 8) that correlates raw sightings, rules out non-issues, promotes recurring problems into normal `Bug` GitHub Issues, catches regressions on previously fixed signatures, and maintains the bounded signature ledger.

**Scope is distinct from application test flakiness.** If a Playwright or Vitest spec fails intermittently because of its own timing, selectors, or seed state, track and fix that as an application test bug — not here. This log covers **CI-platform, runner, registry, and container-startup infrastructure** flakes only.

## Single standing GitHub Issue model (`#2821`)

All GHA infra-flake state lives on standing GitHub Issue **[`#2821` (`GHA Infra-Flake Log`)](https://github.com/advacar-dev/PinPoint/issues/2821)** in `advacar-dev/PinPoint`:

1. **Issue `#2821` body = bounded signature ledger + `Triaged through:` cursor.**
   - Holds one table row per flake **signature** (not per raw sighting), plus the `**Triaged through:** <ISO timestamp>` cursor and brief per-pass triage log bullets.
   - **Single-writer:** only the weekly chores triage pass rewrites `#2821`'s body (via `github-pinpoint` MCP `issue_write` with `method: "update"`).
2. **Issue `#2821` comments = append-only raw sightings.**
   - Any session encountering a confirmed infra flake posts a single-line signed comment on `#2821` via `github-pinpoint` MCP (`add_issue_comment`).
   - Comments are independent inserts, so concurrent sessions never collide on the issue body.
3. **Promoted `Bug` GitHub Issues = real recurring problems.**
   - When weekly triage identifies a recurring or regressed signature worth engineering work, it creates a normal top-level `Bug` GitHub Issue via `github-pinpoint` MCP (`issue_write` with `method: "create"`, `type: "Bug"`, no labels), adds it to [PinPoint org Project #1](https://github.com/orgs/advacar-dev/projects/1), and records `promoted→#<N>` in the ledger row.
4. **Comment-volume rotation (~100 comments).**
   - Issue `#2821` stays open across weeks. If its comment count exceeds ~100 during a weekly triage pass, open a fresh `GHA Infra-Flake Log` (`Task`) issue carrying the updated bounded body ledger forward, cross-link both issues, close the old ledger issue, and update `#2821` references in this runbook, `.agents/skills/pinpoint-chores/SKILL.md`, `.agents/skills/pinpoint-pr-workflow/SKILL.md`, and `docs/agents/issue-tracker.md`.

## Logging a sighting

### When to log

Log a sighting **only when you have judged the failure to be infrastructure**, not a real code, lint, type, or application-test failure. There is no auto-capture of red CI runs. A network timeout, runner loss, registry 5xx, or container-startup failure belongs here; an assertion failure or code regression does not.

### How to log

1. Look up the failing job and step (read-only `gh` helper; falls back to `unknown`):

   ```bash
   job_step=$(gh run view <run-id> --repo advacar-dev/PinPoint --json jobs --jq \
     '[.jobs[] | select(.conclusion=="failure")] as $f | ($f[0].name // "unknown") + "\t" + (([$f[0].steps[]? | select(.conclusion=="failure") | .name] | first) // "unknown")' \
     2>/dev/null || true)
   job=${job_step%%$'\t'*}; job=${job:-unknown}
   step=${job_step#*$'\t'}; [ "$job_step" = "$step" ] && step=unknown; step=${step:-unknown}
   ```

2. Post **one single-line signed comment** on Issue `#2821` via **`github-pinpoint` MCP** (`add_issue_comment` with `owner: "advacar-dev"`, `repo: "PinPoint"`, `issue_number: 2821`):

   ```text
   class=<class> pr=#<pr#> run=https://github.com/advacar-dev/PinPoint/actions/runs/<run-id> job=<job> step=<step> — <one-line symptom> [rerun=green|red|n/a] —<Claude|Antigravity|Codex>
   ```

Field rules:

- `<class>` — one signature class from the taxonomy below.
- `<pr#>` — PR number the failed run belongs to (`0` if on `main` / scheduled run).
- `<run-id>` — numeric GitHub Actions workflow run ID.
- `<one-line symptom>` — concise single-line symptom description (no embedded newlines). Issue `#2821` is public — keep symptoms free of secrets, tokens, emails, and raw env dumps.
- `rerun=green|red|n/a` — outcome if re-run (`n/a` if not yet re-run; `rerun=green` with no code change is the strongest infra-flake signal).
- `—<Claude|Antigravity|Codex>` — em-dash harness signature matching `AGENTS.md` §5.

### Signature taxonomy

| Class                         | Meaning                                                                                        |
| ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `pnpm-install-network`        | `ETIMEDOUT` / `EAI_AGAIN` / `ECONNREFUSED` on `pnpm install`                                   |
| `playwright-browser-download` | Chromium/WebKit binary download flake                                                          |
| `supabase-start`              | Supabase container start failed **after** the 3-retry loop in `.github/actions/setup-supabase` |
| `checkout-download`           | `actions/checkout` 5xx or hang                                                                 |
| `action-setup-download`       | `pnpm/action-setup` / `setup-node` / `mise` / CLI tool download failure                        |
| `registry-5xx`                | npm or binary registry 5xx blips                                                               |
| `runner-lost`                 | Runner died, failed to acquire, or job stranded/cancelled by GitHub infra                      |
| `other`                       | Unclassified — weekly triage assigns a signature slug and new class if a pattern emerges       |

## The signature ledger (Issue `#2821` body)

The issue body holds the bounded markdown table — **one row per flake signature** — plus the `**Triaged through:**` cursor:

```markdown
**Triaged through:** <ISO timestamp of last processed sighting>

| Signature        | Class                       | First seen | Last seen  | Count | Status         | Fix/Issue | Notes                                   |
| ---------------- | --------------------------- | ---------- | ---------- | ----- | -------------- | --------- | --------------------------------------- |
| webkit-dl-503    | playwright-browser-download | 2026-07-08 | 2026-07-12 | 4     | promoted→#2900 | #2900     | WebKit 503 on download, recurring       |
| supabase-3x-fail | supabase-start              | 2026-07-09 | 2026-07-09 | 1     | accepted-noise | —         | Self-healed on rerun, single occurrence |
```

**Signature** is a short stable slug assigned to a failure cluster (finer-grained than `class`) so recurrences and regressions are tracked across months.

**Statuses:**

- `investigating` — seen recently, watching for recurrence before promoting.
- `accepted-noise` — lone self-healing blip or rare upstream hiccup not worth engineering work.
- `promoted→#<N>` — spun out to a `Bug` GitHub Issue (historical pre-cutover rows may reference `PP-xxxx`).
- `fixed` — fix merged and zero recurrences over at least ~2 weeks.
- `regression` — a signature previously marked `fixed` recurred after the fix landed.

## Weekly triage procedure (from `pinpoint-chores` item 8)

This pass can read substantial run/comment history; the chores lead may delegate data gathering to a subagent and review the synthesis before writing.

1. **Read Issue `#2821` and its comments.** Fetch the issue body and comments via `github-pinpoint` MCP (`issue_read` with `method: "get"` and `method: "get_comments"` on `issue_number: 2821`) or read-only `gh issue view 2821 --repo advacar-dev/PinPoint --json body,comments`.
2. **Filter sightings past the cursor.** Keep only sighting comments with `created_at` newer than `**Triaged through:**` (ignore obvious test comments such as `pr=#9999`). Optionally sweep recent failed or retried (`run_attempt > 1`) GitHub Actions runs (`CI`, `Deploy Gate`, `Nightly`, `Claude Review`) created since the last sweep date to catch unlogged infra failures.
3. **Cluster by signature.** Match each new infra sighting to an existing signature row or mint a concise new slug. Exclude non-infra failures (real test assertions, lint/type errors, superseding concurrency cancellations).
4. **Check for regressions.** If a new sighting matches a row currently marked `fixed`, flip its status to `regression` and either reopen the linked GitHub Issue via `github-pinpoint` MCP or open a fresh `Bug` GitHub Issue referencing the prior fix PR.
5. **Promote recurring problems.** When an `investigating` or new signature recurs across independent runs/PRs and warrants a fix, open a `Bug` GitHub Issue via `github-pinpoint` MCP (`issue_write` with `method: "create"`, `type: "Bug"`, no labels), add it to Project #1, and set the row to `promoted→#<N>`. Leave single self-healed blips as `accepted-noise`.
6. **Rewrite `#2821`'s body and advance the cursor.** Update counts, `First seen` / `Last seen`, `**Triaged through:**` (to the newest processed timestamp), and the concise **Triage log** / **Next triage** bullets, then save via `github-pinpoint` MCP (`issue_write` with `method: "update"`, `issue_number: 2821`).
7. **Rotate if comments exceed ~100.** If `#2821` has accumulated more than ~100 comments, open a fresh `GHA Infra-Flake Log` issue carrying the updated body forward, cross-link and close the old issue, and update the issue number references noted above.

## Related

- **Standing ledger issue:** [`#2821` (`GHA Infra-Flake Log`)](https://github.com/advacar-dev/PinPoint/issues/2821)
- **Chores checklist:** `.agents/skills/pinpoint-chores/SKILL.md` (item 8)
- **PR workflow pointers:** `.agents/skills/pinpoint-pr-workflow/SKILL.md` (Phase 3.1 + Phase 4.2)
- **Issue tracker conventions:** `docs/agents/issue-tracker.md`
