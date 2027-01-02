# PR Workflow Scripts

Bash/Node/Python scripts for the GitHub PR lifecycle: CI monitoring, UI screenshots and approval, and the trusted helpers behind the required review checks. No script here merges.

## Architecture

Several PRs can be open at once, each from its own worktree. An agent or a human uses these scripts to monitor and manage them.

Merging is native GitHub. Ruleset `6326455` enforces the gates: required checks `CI Gate`, `Claude Review`, and `pinpoint-gate` (pinned by GitHub App `integration_id`), every conversation resolved, and merging through the merge queue. Agents perform PR writes and merge-queue enqueues via `gh` CLI (`scripts/workflow/pr-threads.py` for review threads; `gh pr merge <PR> --auto --squash` to enqueue, once the ready PR's `Claude Review` run shows on its head), never `--admin` (AGENTS.md §2.2 "Process rules", AGENTS.md §5 "Handing a PR over to merge"). When `pinpoint-gate` holds a PR for Tim, the owning agent requests his review (AGENTS.md §5 "Getting a PR reviewed").

## Scripts

### PR Monitoring

| Script                                | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pr-watch.py <PR>`                    | Wait on one PR head: `--phase ci` for its CI Gate and, once the PR is ready, its Claude Review; `--phase queue` for its merge-queue entry until it merges or the queue drops it. Both poll every 30s with `--expected-head <SHA>` until a terminal verdict (1h ceiling). Progress goes to stderr; stdout is exactly one terminal JSON verdict. A failed check or failed `merge_group` run writes `tmp/gh-monitor/failure-<run>.md` when the run log can be fetched. |
| `claude-review-level.sh [<base-ref>]` | Trusted helper for `.github/workflows/claude-review.yaml`, not an agent step: prints the review level for HEAD against `origin/main`. Line 1 `low`, `medium`, `high`, or `ask`; line 2 the weighted size. Leaves out the lockfile, `drizzle/meta`, fixtures, binaries and feature specs; counts test code at half weight.                                                                                                                                           |
| `claude-review-range.sh <PR> <SHA>`   | Trusted helper for `.github/workflows/claude-review.yaml` (run from main's copy): picks full, incremental (commits since the newest earlier passing check, main's changes left out), or skip. `CLAUDE_REVIEW_CHECK_NAME` keys it on another check; `CLAUDE_REVIEW_SKIP_LEVEL=1` skips the level.                                                                                                                                                                    |

#### `pr-watch.py` flags and terminal verdict

```bash
python3 scripts/workflow/pr-watch.py <PR> --phase ci --expected-head <FULL_SHA>
python3 scripts/workflow/pr-watch.py <PR> --phase queue --expected-head <FULL_SHA>
```

Run it as a background command. It always queries `advacar-dev/PinPoint`, whatever the clone's remotes or `GH_REPO` are. `--phase` and `--expected-head` (full lowercase 40-character SHA) are required together. Usage errors exit 2 with nothing on stdout.

- `--phase ci`: polls CI Gate for the expected head and, on a PR that is not a draft, `Claude Review` too (a draft or a fork PR skips Claude Review; a draft reports `Claude Review (skipped on draft)` instead, so the required check stays missing until the PR is ready). `passed` needs both; a red Claude Review ends the watch `failed` without waiting for CI. A passed verdict carries `unresolved_threads`, Claude Review's findings and any other open threads still to adjudicate. Terminal outcomes: `passed` (exit 0), `failed` / `stale` / `conflicting` (exit 1), `timed_out` / `undetermined` (exit 2). It does not watch `pinpoint-gate`, which can wait on Tim's native GitHub approval indefinitely.
- `--phase queue`: run after `gh pr merge`. One GraphQL query per interval reads the PR's state and `mergeQueueEntry`; it keeps waiting while the PR is queued or auto-merge is armed. A merge drops the entry before the state turns `MERGED`, so a read with neither is settled first: a failing `merge_group` run for this attempt ends it `removed` at once; otherwise it re-reads every 10s for up to 60s until the PR shows `MERGED`, re-enters the queue, or the window ends. Every sleep is clamped to the remaining budget, and a budget spent mid-settle gets one final read that decides. Terminal outcomes: `merged` (exit 0); `removed` (the PR left the queue still open, or was closed), `not_queued` (neither queued nor armed when the watch began), `stale`, `conflicting` (exit 1); `timed_out` / `undetermined` (exit 2). It lists `merge_group` runs only when the PR leaves the queue: on the first read with no entry, and once more just before a `removed` that found no failing run, since the run can go red in between. Each lookup goes by the entry's merge-group commit (`headCommit`) last seen in this enqueue attempt, falling back, when no poll caught one or that commit has no red run (the group was rebuilt after the last poll), to scanning recent runs for the PR's `gh-readonly-queue/<base>/pr-<n>-<sha>` branch created since this attempt was enqueued.
- `--expected-head <SHA>`: if the PR head moves, the watch ends `stale` rather than following the new head. GitHub's transient `UNKNOWN` merge state is not treated as a conflict.

Terminal JSON schema for `--phase ci` (`stdout`):

```json
{
  "schema_version": 2,
  "repository": "advacar-dev/PinPoint",
  "pr": 1234,
  "phase": "ci",
  "expected_head": "40-char-sha",
  "observed_head": "40-char-sha",
  "outcome": "passed",
  "ci_gate": "SUCCESS",
  "claude_review": "SUCCESS",
  "unresolved_threads": 0,
  "merge_state": "CLEAN",
  "detail_url": "https://github.com/...",
  "failure_artifact": null,
  "timestamp": "2026-09-05T12:00:00Z"
}
```

`claude_review` is the head's Claude Review conclusion or status, `SKIPPED_FORK` on a fork PR (draft or not), `SKIPPED_DRAFT` on any other draft, or `UNKNOWN` before the check posts. `unresolved_threads` is counted only on a `passed` verdict, and is `null` otherwise or when GitHub cannot say.

`--phase queue` shares the envelope (`schema_version` through `observed_head`, then `detail_url`, `failure_artifact`, `timestamp`) and replaces the CI fields with its own:

```json
{
  "phase": "queue",
  "outcome": "removed",
  "pr_state": "OPEN",
  "queue_state": "NOT_QUEUED",
  "queue_position": null,
  "merge_state": "UNKNOWN",
  "merge_commit": null,
  "failing_jobs": ["E2E Full", "CI Gate"],
  "failing_group_commit": "40-char-sha",
  "detail_url": "https://github.com/advacar-dev/PinPoint/actions/runs/123",
  "failure_artifact": "/abs/path/tmp/gh-monitor/failure-123.md"
}
```

`queue_state` is the last observed entry state (`QUEUED`, `AWAITING_CHECKS`, `MERGEABLE`, `UNMERGEABLE`, `LOCKED`), `AUTO_MERGE_ARMED`, or `NOT_QUEUED`; `queue_position` is the entry's position while queued. `merge_commit` is set on `merged`. `failing_jobs`, `failing_group_commit`, `detail_url`, and `failure_artifact` are set on `removed` when a `merge_group` run failed; they stay empty for a conflict, a manual dequeue, or a closed PR. `failing_group_commit` is the merge-group commit the failing run was built on; when the branch scan found it instead of the last-seen group commit, stderr says so, and it is the newest red group on the PR's queue branch, not proven to be the one that dropped the PR.

`pr-watch.py` exit codes:

- **0**: `passed` (CI Gate passed on the expected head, and Claude Review too unless the PR is a draft or from a fork) or `merged`.
- **1**: Failure or action required (`failed`, `removed`, `not_queued`, `stale`, `conflicting`).
- **2**: Undetermined / unavailable evidence (`undetermined`, `timed_out`). Exit 2 is not a red CI: re-run the watch once evidence is available rather than hunting for a broken test. (PP-qkl8) If stderr says the PR was not found, check the number instead.

### Compact Validation Progress

`quiet-run.py` keeps child stdout/stderr in a private `0600` log under
`tmp/validation-logs/` and prints only a bounded verdict (used for `check`, `test`,
`test:changed`, `e2e` and `preflight`). On a clean pass the log is deleted; on a warning or
failure a bounded excerpt is shown and the log is kept.

`preflight.sh` runs the canonical preflight phases in order, printing `== <phase>`
before each and stopping at the first failure: readiness, `check:human`, `test:human`,
`db:fast-reset`, `build`, `test:integration`, `test:integration:supabase`,
chromium-only E2E (every spec). `pnpm run preflight` wraps it in `quiet-run.py`;
`pnpm run preflight:human` streams it.

### UI Screenshots

| Script                                                            | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pr-screenshots.mjs [--pages=a,b,c] [--out=<dir>] [--force-auth]` | Local only: shoots the pages in `ui-screenshot-manifest.json` at the three review viewports (desktop 1440×900, large mobile 430×932, small mobile 320×568; `pinpoint-design-bible` §4) into `tmp/pr-screenshots/<short-sha>/` (or `--out`) as `<viewport>-<page-id>.png`, then prints one absolute path per PNG on stdout (progress on stderr) for the PR or for Tim in chat. Uses the server already running: `PORT` from the shell, else this checkout's `dev:lite` (no Docker; signs in fresh as each role), else `pnpm run dev`. Only the full stack runs `auth-setup`, which resets the local database; `--force-auth` applies only there. Nothing is uploaded to GitHub. Agent-runnable — not a merge action. `--pages` needs the **equals** form; the space form errors. |
| `screenshot-server.mjs`                                           | Helper for `pr-screenshots.mjs`: picks the server, tells dev:lite from the full stack, and signs in to dev:lite.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `ui-screenshot-manifest.json`                                     | Page manifest: id → `{ label, route, authRole, seedNeeds }`. Edit to add/remove shot targets.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `ui-paths.txt`                                                    | The one UI path list (extended regexes, matched case-insensitively), mirrored by `pinpoint-gate`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

### Shared helpers

| Script          | Purpose                                                                                                                                                                                                                                                                                                                            |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gh_cli.py`     | Python's one `gh` wrapper: `run_gh(*args, error=...)` returns stdout and raises the caller's exception type on a non-zero exit. `pr-watch.py` and `pr-threads.py` import it; add any new Python workflow script's `gh` calls here rather than duplicating subprocess calls.                                                        |
| `pr-threads.py` | Manage PR review threads via `gh` CLI (`list <PR> [--all]`, `reply <PR> <comment-id> <body>`, `resolve <PRRT_...>`, `unresolve <PRRT_...>`), inheriting the active `GH_CONFIG_DIR`/`GH_TOKEN` identity across local and cloud harnesses without custom MCP servers. Acts on `--repo`, else `GH_REPO`, else `advacar-dev/PinPoint`. |

## Status Token Vocabulary

Scripts emit machine-parseable status with these prefixes:

| Token    | Meaning                                                     | Action                        |
| -------- | ----------------------------------------------------------- | ----------------------------- |
| `PASS:`  | Check passed                                                | Continue                      |
| `FAIL:`  | Hard failure                                                | Block; fix underlying issue   |
| `WAIT:`  | Transient state (e.g., GitHub computing mergeable)          | Retry; may resolve on its own |
| `WARN:`  | Soft gate proceeding with a notice                          | Read the notice; not blocking |
| `BLOCK:` | State mismatch requiring user action (e.g., merge conflict) | Resolve, push, retry          |

The agent reads these tokens from script stdout to decide next steps. Continuation lines are indented and carry no status token, so token parsing is unaffected.

## `gh` CLI vs Script — When to use which

Agents use `gh` CLI for single-command GitHub operations, while dedicated scripts cover multi-step polling, screenshots, and GraphQL review-thread operations.

| Operation                                     | Command / Script                                                                              |
| --------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Create draft PR / mark ready / request review | `gh pr create --draft`, `gh pr ready <PR>`, `gh pr edit <PR> --add-reviewer timothyfroehlich` |
| Read PR metadata / required checks            | `gh pr view <PR>`, `gh pr checks <PR> --required`                                             |
| List / reply to / resolve PR review threads   | `python3 scripts/workflow/pr-threads.py` (`list`, `reply`, `resolve`)                         |
| Apply / remove PR label                       | `gh pr edit <PR> --add-label ...` / `--remove-label ...`                                      |
| Enqueue / arm auto-merge into merge queue     | `gh pr merge <PR> --auto --squash`                                                            |
| Get failed CI logs                            | `gh run view <run-id> --log-failed`                                                           |
| Wait on CI for one PR head                    | `python3 scripts/workflow/pr-watch.py <PR> --phase ci --expected-head <SHA>`                  |
| Wait on a queued PR to merge                  | `python3 scripts/workflow/pr-watch.py <PR> --phase queue --expected-head <SHA>`               |
| Capture UI screenshots                        | `node scripts/workflow/pr-screenshots.mjs` (local)                                            |

## Key Design Decisions

- **Unified `gh` CLI workflow**: works identically across local and cloud agent harnesses without custom MCP server plumbing.
- **Mechanical script output**: scripts emit status tokens (PASS, WARN, WAIT, FAIL, BLOCK) and the table above says what to do per token.
- **GitHub enforces the merge gates**: the ruleset is the one gate implementation, so no script re-evaluates it. The owning agent arms auto-merge once the ready PR's head lists `Claude Review` (`AGENTS.md` §5 "Handing a PR over to merge"), and the ruleset holds the merge until every gate is met. The ruleset's admin bypass is Tim's alone; agents never pass `--admin`.
- **Fail closed on API errors**: a script that cannot determine state exits non-zero.

## Dependencies

- `gh` CLI (authenticated with repository access)
- `jq` for JSON processing
- `python3` (for `pr-watch.py` and `pr-threads.py`)

## Related Docs

- `AGENTS.md` §5 ("Getting a PR reviewed", "Handing a PR over to merge") and `docs/feature-specs/pr-lifecycle-monitoring.md` — Review flow, `pinpoint-gate`, merge queue, and watcher contract.
