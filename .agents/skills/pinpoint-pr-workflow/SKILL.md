---
name: pinpoint-pr-workflow
description: >-
  PinPoint PR lifecycle: drafts, pinpoint-gate approval, Claude Review,
  github-pinpoint / github-pinpoint-mq MCP, merge queue, and reaping. Use when
  opening or managing PRs.
---

# PinPoint PR Workflow

End-to-end pipeline from "I have changes" to "merged in main".

## Tooling contract — MCP first (`pinpoint-agent[bot]`)

Perform all PinPoint PR **writes** through the dedicated GitHub App MCP servers rather than shelling out to `gh` (which runs under Tim's personal account):

- **`github-pinpoint` MCP** (`pinpoint-agent[bot]` identity): creating/updating PRs, posting PR comments, replying to review comments (`add_reply_to_pull_request_comment`), resolving review threads (`pull_request_review_write` with `method: "resolve_thread"`), reading PR metadata/reviews/threads (`pull_request_read`), and managing labels (`issue_write`).
- **`github-pinpoint-mq` MCP**: enqueueing / arming auto-merge (`enqueue_pull_request`) and inspecting queue state (`get_merge_queue_status`).
- **Read-only `gh` CLI** (`gh pr checks <PR> --required`, `gh pr list`, `gh pr view`, `gh run list`) and `scripts/workflow/pr-watch.py` remain unprompted read-only inspection helpers.

Keeping agent writes on `pinpoint-agent[bot]` keeps Tim's personal account unambiguously reserved for human reviews and native `Approve` decisions (`pinpoint-gate`).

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

Use **`github-pinpoint` MCP** (`create_pull_request` with `draft: true`) to open every
agent-created PR as a **GitHub draft**, regardless of size. It stays draft through initial CI
and any UI screenshot review (3.5); marking it ready (3.4) starts `Claude Review`.

### Agent origin

Every PR opened by an agent carries exactly one origin label and a visible signature in
its description. This is a lightweight way to find the implementing harness; it is not
a review, readiness, CI, or merge signal.

1. Sign the final line of the PR description with the implementing harness name:
   `—Claude`, `—Antigravity`, or `—Codex` (matching `REVIEW.md` and `AGENTS.md` §5).
2. Add one label for the implementing harness via `github-pinpoint` `issue_write(method: "update", labels: [...])` (read current labels first — `labels` is full-replacement):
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
the same step via `github-pinpoint` `issue_write(method: "update", labels: [...])` (preserving
other labels). Never apply `ownerless` to a PR you opened yourself; you own that one by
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

The order: push → CI (3.1) → while still a draft, Tim's visual feedback on UI screenshots if the diff touches a UI path (3.5) → mark ready → `Claude Review` (3.4) + adjudicate every thread via `github-pinpoint` MCP (3.2–3.3) → when `pinpoint-gate` holds UI or sensitive paths, request Tim's review and wait for his native GitHub `Approve` (3.5). Each later push repeats CI and `Claude Review` on the new commits.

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
  - If judged to be a GitHub Actions **infra** flake (network timeout, runner loss, download 5xx, container start): log a one-line signed sighting comment on GitHub Issue `#2821` (`GHA Infra-Flake Log`) via `github-pinpoint` MCP (`add_issue_comment`; see `docs/runbooks/gha-flake-log.md`) before retrying.
- `outcome: "stale"` (exit 1): The PR head moved away from `expected_head`. The owner re-checks branch state.
- `outcome: "conflicting"` (exit 1): Merge conflict developed (`DIRTY` or `CONFLICTING`). Merge `origin/main` into the branch and push.
- `outcome: "timed_out"` or `"undetermined"` (exit 2): Re-run or investigate API reachability.

### 3.2 Check for review comments

Read threads via **`github-pinpoint`** `pull_request_read(method: "get_review_comments", owner, repo, pullNumber, perPage: 100)`, or via `python3 scripts/workflow/pr-threads.py list <PR>` when working in a `gh`-only / cloud harness without the MCP server. Each thread carries `is_resolved` (snake_case), `is_outdated`, and a `PRRT_kwDOxxx` node ID for resolving.

### 3.3 Address review comments

Fixing, declining with a one-sentence signed reply, and resolving the thread is AGENTS.md §5 "Review comments"; the rubric is `REVIEW.md`.

Use **`github-pinpoint` MCP** for every review response and resolution (or `python3 scripts/workflow/pr-threads.py reply <PR> <comment-id> --body "<reply>"` and `python3 scripts/workflow/pr-threads.py resolve <PRRT_...>` in `gh`-only / cloud harnesses):

1. Reply to a thread: `add_reply_to_pull_request_comment` (sign with `—Claude` / `—Antigravity` / `—Codex`).
2. Resolve the thread: `pull_request_review_write(method: "resolve_thread", owner, repo, pullNumber, threadId: "PRRT_...")`.

Every unresolved thread counts, whoever opened it — `Claude Review`'s findings, Tim's comments, another agent's. The ruleset requires every conversation resolved, so fix or decline each one and resolve it.

### 3.4 Claude Review

The reviewer is the required `Claude Review` check (`.github/workflows/claude-review.yaml`, spec `docs/feature-specs/pr-lifecycle-monitoring.md`). It reads `REVIEW.md` from `main`, so a PR cannot rescope its own review.

1. **Mark ready.** With current-head CI green and any draft UI screenshot feedback addressed (3.5), mark the PR ready via `github-pinpoint` (`update_pull_request` with `draft: false`). `Claude Review` runs on that event with a full review of the PR. On a draft its job is skipped.
2. **Wait for it.** After marking ready, run the 3.1 watch again on the same head: on a ready PR it waits for `Claude Review` as well as `CI Gate`, and its verdict counts the unresolved threads.
3. **Adjudicate every finding.** Findings arrive as inline review comments: fix each, or decline it with a one-sentence signed reply via `github-pinpoint`, then resolve the thread with `pull_request_review_write(method: "resolve_thread")` (3.3). A finding re-raised after a decline gets the same reply and is resolved again.
4. **Every push is reviewed.** Each later push gets an incremental review of its new commits (main's changes left out), with fresh CI. A PR comment starting with `/claude-review` (posted via `github-pinpoint` as `pinpoint-agent[bot]` or by Tim) re-runs the latest run on the current head for a run that failed or never ran.

**Fork PRs.** GitHub holds a fork PR's workflow runs until Tim clicks "Approve and run"; CI then runs without secrets on GitHub-hosted runners. `Claude Review` is skipped, so one of Tim's agents reviews the diff against `REVIEW.md` and gives him the findings before he approves. `pinpoint-gate` holds every fork PR for his `Approve` and re-arms on every push, whatever it touches.

A local `/code-review` by the owning agent is optional, useful before marking a large change ready so findings are fixed before they become threads. Pass the level first, then the PR number (`medium 1234`; the reverse order silently runs at the last-used level, and omitting the PR number diffs against a possibly stale local `main`). It leaves no gate evidence.

### 3.5 `pinpoint-gate`: Tim's native GitHub `Approve` (UI & sensitive paths)

Ruleset `6326455` requires the **`pinpoint-gate`** GitHub App check (App ID `6222729`, running in private `pinpoint-ops`). It replaces the retired `UI Approval` workflow and `approve-ui.sh`:

- **Low-risk PRs** (touching neither UI paths nor sensitive paths) **auto-pass `pinpoint-gate`**.
- **UI-touching PRs** (matching `scripts/workflow/ui-paths.txt`: `src/app/**/*.tsx`, `src/components/**`, `.css`, Tailwind config, design tokens) and **sensitive-path PRs** (schema/migrations, auth/permissions/middleware, DB layer, API routes, server-action wrappers, security/CSP/sanitizer/rate-limit/observability policies, Next/Vercel/package/toolchain manifests, CI workflows/actions, linter/review/hook configs, workflow/audit/runner/deploy scripts) **hold on `pinpoint-gate`** until Tim submits a single **native GitHub PR `Approve` review** directly on GitHub.
- **No agent proxies approvals.** Never attempt to approve on Tim's behalf or call `pending_deployments`. `pinpoint-agent[bot]` reviews never satisfy `pinpoint-gate`.
- **Re-arming rule:** Pushing further edits to any UI path or sensitive path after Tim's `Approve` review re-arms `pinpoint-gate` for a fresh approval. Clean merges of `main` and pushes touching only non-UI, non-sensitive files preserve his existing approval.
- **Destructive migrations:** `pinpoint-gate` automatically applies a red `destructive-migration` label and lists offending SQL statements on the PR.

#### Request Tim's review

When `pinpoint-gate` holds a PR, the owning agent requests Tim's review once all of these are true:

- the PR is out of draft;
- `CI Gate` and `Claude Review` pass on the current head (on a fork PR `Claude Review` is skipped, and your own review of the diff takes its place);
- every review thread is resolved;
- `pinpoint-gate` is waiting for his `Approve` (`gh pr checks <PR> --required` lists a waiting gate as `fail`).

Call the `github-pinpoint` MCP:

```
update_pull_request(owner: "advacar-dev", repo: "PinPoint", pullNumber: <PR>, reviewers: ["timothyfroehlich"])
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

### 4.1 Enqueueing via `github-pinpoint-mq` MCP

Use **`github-pinpoint-mq` MCP** instead of shelling out to `gh pr merge`:

- **`enqueue_pull_request`** — arms auto-merge / enqueues the PR into the merge queue (only after Tim's explicit merge request when owner sign-off is required, or automatically for spec PRs and low-risk PRs per `docs/feature-specs/pr-lifecycle-monitoring.md` §8.21).
- **`get_merge_queue_status`** — inspects queue position, batch state, and current entries.
- **Jump-queue priority:** Move a PR to the front of the merge queue **only on Tim's explicit request** (§8.32).

**Reporting ready (when waiting on Tim):** request his review first (3.5), then include the PR URL, the output of `gh pr checks <PR> --required`, and (for sensitive-path or UI PRs) the plain-language risk/UI summary so Tim can submit his native GitHub `Approve` review. Add prose only for what the checks cannot say (why a finding was declined, what to watch on deploy).

**Spec PRs merge without asking.** When every changed file is under `docs/feature-specs/` or `.agents/skills/pinpoint-design-bible/`, Tim has already approved the requirement edits before the PR opened, so once the required checks pass and every thread is resolved, enqueue via `github-pinpoint-mq` (`enqueue_pull_request`), watch the queue, and report the merge in one line.

Say "merged" only on the queue watch's `merged` verdict; a PR armed or waiting in the queue is "queued to merge".

**The merge queue.** The queue builds a batched commit of `main` plus the PRs ahead plus this one and runs `CI Gate` on it; `Claude Review` and `pinpoint-gate` pass on `merge_group` without a new review or approval, since each PR passed them on its own head. A branch behind `main` merges as it is. The queue removes a PR whose combined commit conflicts or fails `CI Gate`; its owning session merges `origin/main` in locally (never rebase; AGENTS.md §5 Branches), fixes the failure, pushes, and re-enqueues via `github-pinpoint-mq`.

**Watch the queue.** Right after enqueueing, run the watcher in the background (as in 3.1), pinned to the head you enqueued:

```bash
python3 scripts/workflow/pr-watch.py <PR> --phase queue --expected-head <HEAD_SHA>
```

It also waits while auto-merge is armed and GitHub has not yet enqueued the PR. A PR whose own checks go red is never enqueued and the watch runs to its 1h ceiling, so on a head still in CI, run the 3.1 watch first.

- `outcome: "merged"` (exit 0): the PR merged as `merge_commit`. Go to Phase 5.
- `outcome: "removed"` (exit 1): the queue dropped the PR and it is still open. `detail_url`, `failing_jobs`, and `failure_artifact` describe the failed `merge_group` run; all three are empty when no run failed, as for a conflict or a manual dequeue. Fix it as the merge-queue paragraph above says.
- `outcome: "not_queued"` (exit 1): when the watch began the PR was neither in the queue nor armed for auto-merge, so nothing will merge it. Check `get_merge_queue_status` or the PR page and handle it as `removed`.
- `outcome: "stale"` or `"conflicting"` (exit 1): as in 3.1. A push to a queued PR drops it from the queue.
- `outcome: "timed_out"` or `"undetermined"` (exit 2): re-run the watch.

**A refused enqueue means a gate is unmet.** Read `gh pr checks <PR> --required` and unresolved threads via `github-pinpoint`, fix what is missing, and re-enqueue. Never bypass the ruleset: `--admin`, raw REST/GraphQL merge APIs (`pulls/*/merge`, `mergePullRequest`), and `mcp__*__merge_pull_request` are denied to agents.

### 4.2 Escape hatches (Tim decides; you can inform, not invoke)

When a gate cannot pass for reasons unrelated to the change (an infrastructure flake, a broken workflow, an emergency hotfix), tell Tim which gate and why, and let him choose: he merges himself, or uses his admin bypass. Log a GitHub Actions infra flake first as a comment on GitHub Issue `#2821` (`GHA Infra-Flake Log`) via `github-pinpoint` MCP (see `docs/runbooks/gha-flake-log.md`). Do not suggest a bypass when a merge conflict exists or the change has not been manually verified safe.

### 4.3 Dependabot & Renovate PRs: auto-merge and back-to-back lockfile merges

**Automated merge path:** After `pinpoint-gate` (`6222729`) concludes `success` on an eligible soaked minor/patch `dependabot[bot]` / `renovate[bot]` PR, `pinpoint-ops` automatically arms GitHub Auto-Merge (or enqueues directly via `enqueuePullRequest` if already clean) using the `pinpoint-agent` GitHub App (`6222613`), avoiding GitHub's `GITHUB_TOKEN` anti-recursion block on `merge_group` runs. Major bumps (including transitive), `0.x` minor bumps, lifecycle script/`allowBuilds`/override changes, Supabase CLI bumps, 0-day `security-updates`, and sensitive-path changes are held by `pinpoint-gate` for Tim's native `Approve` review, and any `Claude Review` finding holds the PR until an agent adopts it and resolves the thread.

**Back-to-back lockfile trap:** When two or more Dependabot PRs that both touch `pnpm-lock.yaml` (or any lockfile) are open at once, the second can carry a lockfile that is broken against current `main`.

- **Why:** each Dependabot PR's lockfile diff adds entries in slightly different alphabetical zones based on its own snapshot of `main`. After the first PR merges, git's textual three-way merge of the second doesn't see a conflict because the additions live in non-overlapping line ranges — but both PRs may add the _same_ transitive dep (e.g., `brace-expansion@5.0.6`). The merged lockfile carries a duplicated mapping key, which `pnpm install --frozen-lockfile` rejects with `ERR_PNPM_BROKEN_LOCKFILE`.
- **Why `rebase-strategy: auto` doesn't save you:** "auto" means Dependabot rebases when _the dependency version_ is out of date, not when _the lockfile region_ has shifted under it.
- **What the merge queue changes:** the queue tests each PR on top of `main` and the PRs ahead of it, so the duplicate key fails the `pnpm install --frozen-lockfile` step of the second PR's `merge_group` run and the queue drops that PR instead of breaking `main`. A red install step with `ERR_PNPM_BROKEN_LOCKFILE` on a queued or updated Dependabot PR is this trap, not a flake.
- **Rule:** after the first of two lockfile-touching Dependabot PRs merges, post a `@dependabot rebase` comment via `github-pinpoint` on each remaining one (Dependabot regenerates the lockfile cleanly against current `main`). Wait for the regenerated PR's CI before reporting it ready.

---

## Phase 5: after the merge

Work isn't done at "git push" — it's done when the change is **merged, deployed clean, and cleaned up**.

### 5.1 Main's CI verdict, and the deployment if the PR could break it

**Main's CI / Deploy Gate.** Production promotions are owned by `deploy-gate.yml` (waking-hours schedule + on-demand); never invoke `vercel --prod`, `vercel promote`, `vercel rollback`, `vercel env add|rm production`, or `pnpm run migrate:production` locally. If the PR touches `src/`, a migration, a dependency, `next.config.ts`, or an env-registry change, verify the next deploy gate run (or staging/production health) lands cleanly; skip watching deploys for docs, skills, GitHub workflows, or dev-only scripts.

### 5.2 Cleanup — non-destructive now, destructive on confirmation

Verify linked GitHub Issues auto-closed on merge via `Fixes #N` (or close any non-PR issue via `github-pinpoint` MCP now that the work has merged), file genuine follow-up GitHub Issues (routing unpatched security, PII, billing, or private prod-ops follow-ups to private `advacar-dev/pinpoint-ops`, never public `advacar-dev/PinPoint`), and hand off freely. For destructive cleanup beyond the merged branch's own worktree (deleting other branches or volumes), wait for explicit confirmation.

**Stop the merged branch's services.** Once the PR merges, stop the dev server you started (`pnpm run dev:stop` from inside the worktree, or `preview_stop` for one `preview_start` launched) and the worktree's Supabase stack (`pnpm supabase:stop` from inside the worktree — data is kept, `pnpm supabase:start` brings it back). A merged branch's stack is idle memory on a host running several of them. Skip it when you have a concrete reason the stack is still in use: follow-up work in this same worktree is next, Tim is still looking at the preview, or another session shares the stack. Say which you did in the hand-off.

**Then reap the merged worktree:**

```bash
python3 scripts/worktree_reap.py --apply --branch <branch>
```

It removes the merged branch's worktree, its Supabase stack and volumes, and its slot, only on positive proof (the merged PR's head is local `HEAD` and the tree is clean); anything else it leaves alone and reports. A worktree that still holds a live process, your own session's shell included, reads KEEP and stays; a later run from another session, or the SessionStart reap nudge, reclaims it. If it reports the volume state `UNKNOWN`, run `python3 scripts/worktree_reap.py --apply` once the daemon is reachable. Skip the reap for the same reasons you skip stopping the stack.

### 5.3 Hand off

Hand off for the next session.

---

## MCP gotchas reference

- **Use `github-pinpoint` + `github-pinpoint-mq` for PinPoint PR operations**: PR comments, review replies, `pull_request_review_write` (`method: "resolve_thread"`), labels, and `enqueue_pull_request` / `get_merge_queue_status`.
- **snake_case fields**: responses use `is_resolved`, `submitted_at`, `head.sha`, `commit.committer.date`. Not camelCase.
- **Pagination**: cap `perPage` to 100 on list methods. Use cursor pagination via `after` for GraphQL.
- **Labels are full-replacement**: `issue_write(method: "update", labels: [...])` REPLACES the entire label set. Read current first.
- **`resolve_thread` ignores owner/repo/pullNumber**: only `threadId` matters, but the schema requires the others.
- **Thread IDs**: `PRRT_kwDOxxx` format from `get_review_comments` output.

## Cross-reference

- Status tokens (`PASS`/`FAIL`/`WAIT`/`WARN`/`BLOCK`) and what to do for each: `scripts/workflow/AGENTS.md`
- Spec: `docs/feature-specs/pr-lifecycle-monitoring.md`
