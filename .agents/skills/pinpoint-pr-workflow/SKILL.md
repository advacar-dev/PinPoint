---
name: pinpoint-pr-workflow
description: >-
  PinPoint PR lifecycle: drafts, pinpoint-gate approval, Claude Review,
  gh CLI / pr-threads.py (timothyfroehlich-agent), merge queue, and reaping.
  Use when opening or managing PRs.
---

# PinPoint PR Workflow

End-to-end pipeline from "I have changes" to "merged in main".

## Tooling contract — `gh` CLI as `timothyfroehlich-agent`

Perform all PinPoint PR and issue operations via **`gh` CLI** (and `scripts/workflow/pr-threads.py`) running under the dedicated **`timothyfroehlich-agent`** machine user (`GH_CONFIG_DIR=~/.config/gh-agent` locally via harness env/hooks; GitHub OAuth / `GH_TOKEN` in cloud):

- **PR lifecycle (`gh` CLI):** `gh pr create --draft`, `gh pr ready <PR>`, `gh pr edit <PR> --add-reviewer timothyfroehlich`, `gh pr edit <PR> --add-label ...` / `--remove-label ...`, `gh pr comment <PR>`, `gh pr checks <PR> --required`, `gh pr view <PR>`.
- **Review threads (`scripts/workflow/pr-threads.py`):** `list <PR>`, `reply <PR> <comment-id> --body "<reply>"`, `resolve <PRRT_...>`, `unresolve <PRRT_...>`.
- **Merge queue (`gh` CLI):** `gh pr merge <PR> --auto --squash` to arm auto-merge / enqueue into the merge queue (never `--admin` or raw merge APIs), plus `scripts/workflow/pr-watch.py` for CI and queue verdicts.

Keeping agent writes on `timothyfroehlich-agent` keeps Tim's personal `@timothyfroehlich` account unambiguously reserved for human reviews, native `Approve` decisions (`pinpoint-gate`), and admin actions.

## When to use — pick your entry phase

- Uncommitted changes in tree → **Phase 1: Commit**
- Local commits, no PR yet → **Phase 2: PR**
- PR open, required checks or conversations not yet clean → **Phase 3: Review**
- Required checks green, every conversation resolved → **Phase 4: Merge / Queue**
- The PR has merged → **Phase 5: after the merge**

---

## Phase 1: Commit

Branch rules (never on `main`, never rebase, verify `git branch -vv` tracks your branch) are
AGENTS.md §5 "Branches". Which gate to run before committing is AGENTS.md §2.2 "Process rules"
and the §5 key-commands table; which tests to run is AGENTS.md §5 "Which tests to run" —
canonical, don't duplicate here.

### Commit message

Conventional commits: `<type>(<scope>): <description>`. Nothing enforces this — there is no
commit-msg hook and no commitlint, so it rests on you.

Types: `feat`, `fix`, `refactor`, `chore`, `docs`, `test`, `style`.

PinPoint scopes: `issues`, `machines`, `auth`, `ui`, `db`, `e2e`, `agents`, `workflow`, `hooks`, `forms`, `notifications`, etc. — use the most-affected area.

---

## Phase 2: PR

Before opening the PR, stop for Tim's approval of any UI change (rendered screenshots, the
AGENTS.md "Early UI review gate") and of any feature-spec requirement edit (the exact diff,
AGENTS.md "Documentation"). With those approved, or with neither in the change, open the PR.

Use `gh pr create --draft` (running as `timothyfroehlich-agent`) to open every
agent-created PR as a **GitHub draft**, regardless of size. It stays draft through initial CI
and any UI screenshot review (3.5); marking it ready (3.4) starts `Claude Review`.

### Agent origin

Every PR opened by an agent carries exactly one origin label and a visible signature in
its description. This is a lightweight way to find the implementing harness; it is not
a review, readiness, CI, or merge signal.

1. Sign the final line of the PR description with the implementing harness name:
   `—Claude`, `—Antigravity`, or `—Codex` (matching `REVIEW.md` and `AGENTS.md` §5).
2. Add one label for the implementing harness via `gh pr edit <PR> --add-label <label>`:
   - Claude Code → `Claude`
   - Codex → `Codex`
   - Antigravity → `Agy`

Preserve the PR's other labels and description content. Do not replace the origin label
or signature on a PR another agent opened; its attribution remains with the original
implementer.

### `ownerless`: the unowned-PR queue

`ownerless` is the companion signal to the origin label. Origin says who opened the PR;
`ownerless` says nobody is driving it. It is applied only by unattended bots — scheduled
Claude cloud routines (in their own prompts), Dependabot and Renovate (from
`.github/dependabot.yml` and `.github/renovate.json`) — which open a PR and then stop, so
no session is watching CI, adjudicating review threads, or taking it to merge-ready.

`gh pr list --label ownerless` is therefore the queue of open work with no owner. When you
adopt one, you take on the full Phase 3 obligation for it, so remove the `ownerless` label in
the same step via `gh pr edit <PR> --remove-label ownerless`. Never apply `ownerless` to a PR you opened yourself; you own that one by
definition.

### PR description template

```
## Summary

- [1-3 bullets summarizing what changed and why]

## Test Plan

- [ ] [bulleted markdown checklist of TODOs for testing the PR]

## Related Issues

Closes #N (if applicable)

—<Claude|Antigravity|Codex>
```

---

## Phase 3: Review (CI, `pinpoint-gate`, Claude Review, threads)

The order: push → CI (3.1) → while still a draft, Tim's visual feedback on UI screenshots if the diff touches a UI path (3.5) → mark ready and arm auto-merge (`gh pr merge <PR> --auto --squash`, 3.4 & 4.1) → `Claude Review` (3.4) + adjudicate every thread via `scripts/workflow/pr-threads.py` (3.2–3.3) → when `pinpoint-gate` holds UI or sensitive paths, request Tim's review so his single native GitHub `Approve` review triggers the merge (3.5). Each later push repeats CI and `Claude Review` on the new commits.

### Waiting on CI

Run the watcher as a background command (Claude Code: Bash with `run_in_background`; other harnesses: their background-task equivalent) so the wait costs no tokens. It polls until a terminal verdict, then prints one JSON object on stdout (progress goes to stderr) and exits 0 passed / 1 act on it / 2 timed out or undetermined. Never hand-roll a polling loop.

---

### 3.1 Watch CI

After pushing a commit at `HEAD_SHA`, watch CI in the background:

```bash
python3 scripts/workflow/pr-watch.py <PR> --phase ci --expected-head <HEAD_SHA>
```

A green `CI Gate` on the current head is what the ruleset requires. A green run for an
older SHA does not qualify.

**Handling the CI result**:

- `outcome: "passed"` (exit 0): `CI Gate` passed on `HEAD_SHA`, and on a ready PR `Claude Review` passed too. On a draft, continue with 3.5 (UI paths) or mark ready (3.4). On a ready PR, adjudicate the `unresolved_threads` it reports (3.3).
- `outcome: "failed"` (exit 1): `CI Gate` or `Claude Review` failed; `ci_gate` and `claude_review` say which. When it can fetch the failed-step log, the watcher saves it and returns its path as `failure_artifact` (under `tmp/gh-monitor/`); if `failure_artifact` is null, open `detail_url` for the run log. Address the failure, commit, and push.
  - If judged to be a GitHub Actions **infra** flake (network timeout, runner loss, download 5xx, container start): log a one-line signed sighting comment on GitHub Issue `#2821` (`GHA Infra-Flake Log`) via `gh issue comment 2821 --repo advacar-dev/PinPoint --body ...` (see `docs/runbooks/gha-flake-log.md`) before retrying.
- `outcome: "stale"` (exit 1): The PR head moved away from `expected_head`. The owner re-checks branch state.
- `outcome: "conflicting"` (exit 1): Merge conflict developed (`DIRTY` or `CONFLICTING`). Merge `origin/main` into the branch and push.
- `outcome: "timed_out"` or `"undetermined"` (exit 2): Re-run or investigate API reachability.

### 3.2 Check for review comments

Read unresolved threads via `python3 scripts/workflow/pr-threads.py list <PR>` (add `--all` to include resolved threads). Each thread carries `thread_id` (`PRRT_kwDOxxx`), `is_resolved`, `is_outdated`, and `comments[].id` (numeric comment ID for inline replies).

### 3.3 Address review comments

Fixing, declining with a one-sentence signed reply, and resolving the thread is AGENTS.md §5 "Review comments"; the rubric is `REVIEW.md`.

Use `scripts/workflow/pr-threads.py` for every review response and resolution:

1. Reply to a thread: `python3 scripts/workflow/pr-threads.py reply <PR> <comment-id> --body "<reply>"` (sign with `—Claude` / `—Antigravity` / `—Codex`; `--body` or `--body-file -` handles leading `-`).
2. Resolve the thread: `python3 scripts/workflow/pr-threads.py resolve <PRRT_...>`.

Every unresolved thread counts, whoever opened it — `Claude Review`'s findings, Tim's comments, another agent's. The ruleset requires every conversation resolved, so fix or decline each one and resolve it.

### 3.4 Claude Review

The reviewer is the required `Claude Review` check (`.github/workflows/claude-review.yaml`, spec `docs/feature-specs/pr-lifecycle-monitoring.md`). It reads `REVIEW.md` from `main`, so a PR cannot rescope its own review.

1. **Mark ready and arm auto-merge.** With current-head CI green and any draft UI screenshot feedback addressed (3.5), mark the PR ready via `gh pr ready <PR>` and enable auto-merge via `gh pr merge <PR> --auto --squash` (`docs/feature-specs/pr-lifecycle-monitoring.md` §8.6, §8.21). `Claude Review` runs on the ready event with a full review of the PR. On a draft its job is skipped.
2. **Wait for it.** After marking ready, run the 3.1 watch again on the same head: on a ready PR it waits for `Claude Review` as well as `CI Gate`, and its verdict counts the unresolved threads.
3. **Adjudicate every finding.** Findings arrive as inline review comments: fix each, or decline it with a one-sentence signed reply via `pr-threads.py reply`, then resolve the thread with `pr-threads.py resolve` (3.3). A finding re-raised after a decline gets the same reply and is resolved again.
4. **Every push is reviewed.** Each later push gets an incremental review of its new commits (main's changes left out), with fresh CI. A PR comment starting with `/claude-review` (posted via `gh pr comment <PR> --body "/claude-review"` as `timothyfroehlich-agent` or by Tim) re-runs the latest run on the current head for a run that failed or never ran.

**Fork PRs.** GitHub holds a fork PR's workflow runs until Tim clicks "Approve and run"; CI then runs without secrets on GitHub-hosted runners. `Claude Review` is skipped, so one of Tim's agents reviews the diff against `REVIEW.md` and gives him the findings before he approves. `pinpoint-gate` holds every fork PR for his `Approve` and re-arms on every push, whatever it touches.

A local `/code-review` by the owning agent is optional, useful before marking a large change ready so findings are fixed before they become threads. Pass the level first, then the PR number (`medium 1234`; the reverse order silently runs at the last-used level, and omitting the PR number diffs against a possibly stale local `main`). It leaves no gate evidence.

### 3.5 `pinpoint-gate`: Tim's native GitHub `Approve` (UI & sensitive paths)

Ruleset `6326455` requires the **`pinpoint-gate`** GitHub App check (App ID `6222729`, running in private `pinpoint-ops`). It replaces the retired `UI Approval` workflow and `approve-ui.sh`:

- **Low-risk PRs** (touching neither UI paths nor sensitive paths) **auto-pass `pinpoint-gate`**.
- **UI-touching PRs** (matching `scripts/workflow/ui-paths.txt`: `src/app/**/*.tsx`, `src/components/**`, `.css`, Tailwind config, design tokens) and **sensitive-path PRs** (schema/migrations, auth/permissions/middleware, DB layer, API routes, server-action wrappers, security/CSP/sanitizer/rate-limit/observability policies, Next/Vercel/package/toolchain manifests, CI workflows/actions, linter/review/hook configs, workflow/audit/runner/deploy scripts) **hold on `pinpoint-gate`** until Tim submits a single **native GitHub PR `Approve` review** directly on GitHub.
- **No agent proxies approvals.** Never attempt to approve on Tim's behalf or call `pending_deployments`. Reviews from `timothyfroehlich-agent` or `pinpoint-agent[bot]` never satisfy `pinpoint-gate`.
- **Re-arming rule:** Pushing further edits to any UI path or sensitive path after Tim's `Approve` review re-arms `pinpoint-gate` for a fresh approval. Clean merges of `main` and pushes touching only non-UI, non-sensitive files preserve his existing approval.
- **Destructive migrations:** `pinpoint-gate` automatically applies a red `destructive-migration` label and lists offending SQL statements on the PR.

#### Request Tim's review

When `pinpoint-gate` holds a PR, the owning agent requests Tim's review once all of these are true:

- the PR is out of draft;
- `CI Gate` and `Claude Review` pass on the current head (on a fork PR `Claude Review` is skipped, and your own review of the diff takes its place);
- every review thread is resolved;
- `pinpoint-gate` is waiting for his `Approve` (`gh pr checks <PR> --required` lists a waiting gate as `fail`).

Run:

```bash
gh pr edit <PR> --add-reviewer timothyfroehlich
```

The request gives Tim a clear `Approve` button in the GitHub phone app, and keeps his review list to PRs he can approve now. When a later push re-arms the gate, request again once the same conditions hold. A PR that passes the gate gets no request, and neither does the screenshot look at a draft (below).

#### Sensitive-path PRs (no UI changes)

Provide a plain-language summary of the sensitive changes and their risk in your handoff (and PR description), link the PR URL, and request his review ("Request Tim's review" above).

#### UI-touching PRs (visual review while still a draft)

Tim reviews rendered UI by eye, not by reading a diff. Show him screenshots while the PR is still a draft — before updating E2E tests — so no E2E work rides on a layout he has not seen. The commit-time `ui-screenshot-reminder` hook nudges on UI commits.

1. **Capture.** With the dev server (`pnpm run dev`) and Supabase (`pnpm supabase:start`) running on a committed, pushed tree:
   ```
   node scripts/workflow/pr-screenshots.mjs [--pages=a,b,c]
   ```
   It shoots the pages in `scripts/workflow/ui-screenshot-manifest.json` at the three review viewports (`pinpoint-design-bible` §4: desktop 1440×900, large mobile 430×932, small mobile 320×568) into `tmp/pr-screenshots/<short-sha>/` and prints one path per PNG. `--pages` takes only the equals form. The first run, or a stale login, regenerates `e2e/.auth/*.json` through the `auth-setup` Playwright project, which resets and reseeds the local dev DB. For a state the manifest cannot reach (a dialog open, a toggle set), shoot it in the browser pane (`preview_start`, then `resize_window` and a screenshot) at the same three sizes.
2. **Show.** Present each changed page's three sizes side by side and offer the running dev server (`preview_start`) for hands-on review.
   - In Claude Code Desktop, you can copy [`assets/ui-signoff.html`](assets/ui-signoff.html) to the scratchpad as `ui-signoff-<PR>.html`, fill its JSON block (`pr`, `title`, `head`, `captured`, `status: "waiting"`, `pages`), publish it with the Artifact tool (`capabilities: {comments: {}}`, `icon: "check"`, `files` mapping each shot), and send Tim the link. Request-changes comments come back to the publishing session.
   - **Fallback**, when the Artifact tool is unavailable: `SendUserFile` (`display: "render"`) with each page's three sizes together, or give him the printed paths and dev server URL.
3. **Native GitHub `Approve`.** Once the UI looks right (and E2E tests / Claude Review are finished, so no later UI/sensitive edits re-arm the gate), request his review ("Request Tim's review" above) and link the PR; he submits a **native GitHub `Approve` review**. That single click satisfies `pinpoint-gate` for both UI and any sensitive paths on the PR.

A UI-path edit with no rendered effect still triggers `pinpoint-gate`: tell Tim it renders nothing new so he can approve directly from the PR description.

---

## Phase 4: Merge & Merge Queue

GitHub's ruleset `6326455` enforces every merge gate natively: required checks **`CI Gate`**, **`Claude Review`**, and **`pinpoint-gate`** (pinned by App `integration_id` `6222729`), every review conversation resolved, and merging through the **merge queue**.

### 4.1 Enqueueing into the merge queue

Use `gh pr merge <PR> --auto --squash` (running as `timothyfroehlich-agent`) to arm auto-merge / enqueue into the merge queue:

- **When to arm auto-merge:** enable auto-merge whenever marking a pull request ready (`docs/feature-specs/pr-lifecycle-monitoring.md` §8.6, §8.21). Low-risk PRs (including spec PRs) auto-pass `pinpoint-gate` and squash-merge through the merge queue once `CI Gate`, `Claude Review`, and every review thread are clean. UI and sensitive-path PRs remain held by `pinpoint-gate`, so Tim's single native GitHub `Approve` review satisfies the gate and immediately triggers the merge queue without another round-trip.
- **Jump-queue priority:** Move a PR to the front of the merge queue **only on Tim's explicit request** (§8.32).

**Reporting ready (when held by `pinpoint-gate`):** with auto-merge armed, `CI Gate` and `Claude Review` green, and every thread resolved, request Tim's review first (3.5), then include the PR URL, the output of `gh pr checks <PR> --required`, and the plain-language risk/UI summary so Tim can submit his native GitHub `Approve` review to trigger the merge. Add prose only for what the checks cannot say (why a finding was declined, what to watch on deploy).

Say "merged" only on the queue watch's `merged` verdict; a PR armed or waiting in the queue is "queued to merge".

**The merge queue.** The queue builds a batched commit of `main` plus the PRs ahead plus this one and runs `CI Gate` on it; `Claude Review` and `pinpoint-gate` pass on `merge_group` without a new review or approval, since each PR passed them on its own head. A branch behind `main` merges as it is. The queue removes a PR whose combined commit conflicts or fails `CI Gate`; its owning session merges `origin/main` in locally (never rebase; AGENTS.md §5 Branches), fixes the failure, pushes, and re-enqueues via `gh pr merge <PR> --auto --squash`.

**Watch the queue.** Right after enqueueing, run the watcher in the background (as in 3.1), pinned to the head you enqueued:

```bash
python3 scripts/workflow/pr-watch.py <PR> --phase queue --expected-head <HEAD_SHA>
```

It also waits while auto-merge is armed and GitHub has not yet enqueued the PR. A PR whose own checks go red is never enqueued and the watch runs to its 1h ceiling, so on a head still in CI, run the 3.1 watch first.

- `outcome: "merged"` (exit 0): the PR merged as `merge_commit`. Go to Phase 5.
- `outcome: "removed"` (exit 1): the queue dropped the PR and it is still open. `detail_url`, `failing_jobs`, and `failure_artifact` describe the failed `merge_group` run; all three are empty when no run failed, as for a conflict or a manual dequeue. Fix it as the merge-queue paragraph above says.
- `outcome: "not_queued"` (exit 1): when the watch began the PR was neither in the queue nor armed for auto-merge, so nothing will merge it. Check `gh pr view <PR> --json mergeStateStatus,autoMergeRequest` or the PR page and handle it as `removed`.
- `outcome: "stale"` or `"conflicting"` (exit 1): as in 3.1. A push to a queued PR drops it from the queue.
- `outcome: "timed_out"` or `"undetermined"` (exit 2): re-run the watch.

**A refused enqueue means a gate is unmet.** Read `gh pr checks <PR> --required` and unresolved threads via `python3 scripts/workflow/pr-threads.py list <PR>`, fix what is missing, and re-enqueue. Never bypass the ruleset: `--admin`, raw REST/GraphQL merge APIs (`pulls/*/merge`, `mergePullRequest`), and `mcp__*__merge_pull_request` are denied to agents.

### 4.2 Escape hatches (Tim decides; you can inform, not invoke)

When a gate cannot pass for reasons unrelated to the change (an infrastructure flake, a broken workflow, an emergency hotfix), tell Tim which gate and why, and let him choose: he merges himself, or uses his admin bypass. Log a GitHub Actions infra flake first as a comment on GitHub Issue `#2821` (`GHA Infra-Flake Log`) via `gh issue comment 2821 --repo advacar-dev/PinPoint --body ...` (see `docs/runbooks/gha-flake-log.md`). Do not suggest a bypass when a merge conflict exists or the change has not been manually verified safe.

### 4.3 Dependabot & Renovate PRs: auto-merge and back-to-back lockfile merges

**Automated merge path:** After `pinpoint-gate` (`6222729`) concludes `success` on an eligible soaked minor/patch `dependabot[bot]` / `renovate[bot]` PR, `pinpoint-ops` automatically arms GitHub Auto-Merge (or enqueues directly via `enqueuePullRequest` if already clean) using the `pinpoint-agent` GitHub App (`6222613`), avoiding GitHub's `GITHUB_TOKEN` anti-recursion block on `merge_group` runs. Major bumps (including transitive), `0.x` minor bumps, lifecycle script/`allowBuilds`/override changes, Supabase CLI bumps, 0-day `security-updates`, and sensitive-path changes are held by `pinpoint-gate` for Tim's native `Approve` review, and any `Claude Review` finding holds the PR until an agent adopts it and resolves the thread.

**Back-to-back lockfile trap:** When two or more Dependabot PRs that both touch `pnpm-lock.yaml` (or any lockfile) are open at once, the second can carry a lockfile that is broken against current `main`.

- **Why:** each Dependabot PR's lockfile diff adds entries in slightly different alphabetical zones based on its own snapshot of `main`. After the first PR merges, git's textual three-way merge of the second doesn't see a conflict because the additions live in non-overlapping line ranges — but both PRs may add the _same_ transitive dep (e.g., `brace-expansion@5.0.6`). The merged lockfile carries a duplicated mapping key, which `pnpm install --frozen-lockfile` rejects with `ERR_PNPM_BROKEN_LOCKFILE`.
- **Why `rebase-strategy: auto` doesn't save you:** "auto" means Dependabot rebases when _the dependency version_ is out of date, not when _the lockfile region_ has shifted under it.
- **What the merge queue changes:** the queue tests each PR on top of `main` and the PRs ahead of it, so the duplicate key fails the `pnpm install --frozen-lockfile` step of the second PR's `merge_group` run and the queue drops that PR instead of breaking `main`. A red install step with `ERR_PNPM_BROKEN_LOCKFILE` on a queued or updated Dependabot PR is this trap, not a flake.
- **Rule:** after the first of two lockfile-touching Dependabot PRs merges, post a `@dependabot rebase` comment via `gh pr comment <PR> --body "@dependabot rebase"` on each remaining one (Dependabot regenerates the lockfile cleanly against current `main`). Wait for the regenerated PR's CI before reporting it ready.

---

## Phase 5: after the merge

Work isn't done at "git push" — it's done when the change is **merged, deployed clean, and cleaned up**.

### 5.1 Main's CI verdict, and the deployment if the PR could break it

**Main's CI / Deploy Gate.** Production promotions are owned by `deploy-gate.yml` (waking-hours schedule + on-demand); never invoke `vercel --prod`, `vercel promote`, `vercel rollback`, `vercel env add|rm production`, or `pnpm run migrate:production` locally. If the PR touches `src/`, a migration, a dependency, `next.config.ts`, or an env-registry change, verify the next deploy gate run (or staging/production health) lands cleanly; skip watching deploys for docs, skills, GitHub workflows, or dev-only scripts.

### 5.2 Cleanup — non-destructive now, destructive on confirmation

Verify linked GitHub Issues auto-closed on merge via `Fixes #N` (or close any non-PR issue via `gh issue close <N>` now that the work has merged), file genuine follow-up GitHub Issues (routing unpatched security, PII, billing, or private prod-ops follow-ups to private `advacar-dev/pinpoint-ops`, never public `advacar-dev/PinPoint`), and hand off freely. For destructive cleanup beyond the merged branch's own worktree (deleting other branches or volumes), wait for explicit confirmation.

**Stop the merged branch's services.** Once the PR merges, stop the dev server you started (`pnpm run dev:stop` from inside the worktree, or `preview_stop` for one `preview_start` launched) and the worktree's Supabase stack (`pnpm supabase:stop` from inside the worktree — data is kept, `pnpm supabase:start` brings it back). A merged branch's stack is idle memory on a host running several of them. Skip it when you have a concrete reason the stack is still in use: follow-up work in this same worktree is next, Tim is still looking at the preview, or another session shares the stack. Say which you did in the hand-off.

**Then reap the merged worktree:**

```bash
python3 scripts/worktree_reap.py --apply --branch <branch>
```

It removes the merged branch's worktree, its Supabase stack and volumes, and its slot, only on positive proof (the merged PR's head is local `HEAD` and the tree is clean); anything else it leaves alone and reports. A worktree that still holds a live process, your own session's shell included, reads KEEP and stays; a later run from another session reclaims it. If it reports the volume state `UNKNOWN`, run `python3 scripts/worktree_reap.py --apply` once the daemon is reachable. Skip the reap for the same reasons you skip stopping the stack.

### 5.3 Hand off

Hand off for the next session.

---

## `gh` & `pr-threads.py` gotchas reference

- **Identity isolation:** Local harnesses inject `GH_CONFIG_DIR=~/.config/gh-agent` and `GIT_SSH_COMMAND` automatically so all `gh` and `git` operations run as `timothyfroehlich-agent`; never call `gh auth switch` against `~/.config/gh`.
- **Thread IDs:** `pr-threads.py list <PR>` returns `thread_id` (`PRRT_kwDOxxx`, used with `resolve`/`unresolve`) and `comments[].id` (numeric comment ID, used with `reply`).
- **Leading hyphens in replies:** Pass `--body "<text>"` or `--body-file -` to `pr-threads.py reply` so replies starting with `-` aren't parsed as CLI flags.

## Cross-reference

- Status tokens (`PASS`/`FAIL`/`WAIT`/`WARN`/`BLOCK`) and what to do for each: `scripts/workflow/AGENTS.md`
- Spec: `docs/feature-specs/pr-lifecycle-monitoring.md`
