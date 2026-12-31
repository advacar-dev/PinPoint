# PR Lifecycle Monitoring — Feature Spec

**Status: draft.**

**What this document is.** The requirements for PinPoint's PR lifecycle monitoring: how agents watch PRs in the background, which gates a pull request passes before it merges, and how agents act on results. No implementation detail — design records and code carry that. It describes the intended final state only; what the code does or used to do lives solely in the Known divergences table. Each requirement is numbered for citation. When code and spec disagree, either the code is wrong or this document gets amended — never silently neither.

**Related records.** `docs/feature-specs/release-pipeline.md` (pre-merge checks, deploy gate, and migration classification), `docs/feature-specs/agent-hooks-and-process.md` (local agent permissions and guards), `scripts/workflow/AGENTS.md` (exit code and terminal JSON semantics), `.agents/skills/pinpoint-pr-workflow/SKILL.md` (PR workflow phases).

---

## 1. Concepts

- **Watch** — an asynchronous background observation of a PR lifecycle phase anchored to a specific commit. Runs until a terminal verdict or timeout without blocking agent turns.
- **Phase** — the lifecycle stage under observation: **CI** (aggregate check gate completion, and Claude Review once the pull request is out of draft).
- **Expected head** — the commit SHA the watch is anchored to. Detects PR branch updates so agents never act on stale commits.
- **Terminal verdict** — an authoritative, machine-readable JSON object emitted upon completion that gives the main agent everything needed to take its next step without follow-up queries.
- **Failure artifact** — a targeted markdown summary of failed CI steps and errors written to disk, sparing the main agent from fetching or parsing raw workflow logs.
- **Required checks** — the checks the repository ruleset requires on a pull request's head before it can merge: CI Gate, Claude Review, and `pinpoint-gate` (pinned by its GitHub App `integration_id`).
- **pinpoint-gate** — the unified GitHub App required check (App ID `6222729`) running in the private ops service (`pinpoint-ops`), pinned by its App `integration_id` in the repository ruleset, that enforces the trusted PR source allowlist, gates UI and sensitive-path pull requests, evaluates dependency-update auto-merge eligibility, maintains orthogonal gate/decision and destructive-migration PR labels, and runs inline shadow risk evaluation via `gemini-decision-2`.
- **Claude Review** — the automated Claude Code review that runs in CI on the owner's Claude subscription and reports findings as inline review comments.
- **Reviewed range** — the commits a Claude Review run covers: the whole pull request on the first run, and afterwards the commits since the newest earlier head whose Claude Review passed, with the base branch's changes left out.
- **Review level** — the effort a Claude Review runs at (low, medium, or high), chosen from the weighted diff size of the reviewed range.
- **Weighted diff size** — the reviewed range's changed lines, with generated and fixture content left out and test code counted at half weight (§8.15).
- **UI path** — a file whose change can alter what renders: page and layout components, shared components, stylesheets, Tailwind configuration, and design tokens.
- **UI sign-off** — the owner's approval of a pull request's UI changes, given directly via a native GitHub pull request `Approve` review (unified with sensitive-change approval under `pinpoint-gate`).
- **Sensitive path** — a file whose change can alter PinPoint's security perimeter, data model, deployment, or release gates: database schema and migrations, authentication, authorization, request middleware, the database access layer, API routes, server-action wrappers, MCP/rate-limit/sanitization/observability security policies, Next.js and Vercel runtime configuration, package/workspace/toolchain manifests, CI workflows and actions, linter/security/review configurations, agent hook configurations, and workflow/audit/runner/deploy scripts.
- **Sensitive-change approval** — the owner's native GitHub pull request `Approve` review covering a pull request whose changes touch a sensitive path.
- **Agent identity (`pinpoint-agent`)** — the dedicated GitHub App identity under which coding agents perform GitHub pull request writes via GitHub MCP, distinct from the owner's personal account.
- **Trusted PR source** — a non-fork pull request (`head.repo.full_name === base.repo.full_name`) authored by `@timothyfroehlich` or an explicitly allowlisted bot (`pinpoint-agent[bot]`, `dependabot[bot]`, `renovate[bot]`, `claude[bot]`, `github-actions[bot]`).
- _Retired 2026-12-14:_ UI Approval (standalone GitHub Actions check). Replaced by the unified `pinpoint-gate` GitHub App check.
- _Retired 2026-09-24:_ automated reviewer, review hierarchy, promotion trigger, re-review request, review quota, in-progress review, concurrent review, first-success verdict, and actionable review prompt. CodeRabbit and Codex no longer provide review coverage.
- _Retired 2026-10-25:_ local review, review record, draft gate, and the review watch phase. The Claude Review check replaced the owning agent's local review record.

---

## 2. Launching a watch

- **2.1** A watch is defined by four core parameters: the worktree path, the PR number, the phase (`ci`), and the expected head SHA. An optional PR title may be supplied for diagnostic logging. The launching command defaults the worktree to the current working directory when invoked in place.
- **2.2** A watch executes as a non-blocking background process, consuming zero main-agent context tokens while running.
- **2.3** Invalid parameters, missing executables, or corrupt worktrees fail immediately at launch rather than hanging or polling.
- **2.4** Invocation syntax and semantics are identical across all agent harnesses.

---

## 3. Terminal verdicts

- **3.1** Every watch terminates with exactly one structured JSON verdict emitted to standard output.
- **3.2** A terminal verdict contains the complete decision state: PR number, phase, expected and observed head SHAs, outcome, CI gate status, Claude Review status, unresolved thread count, merge state, timestamp, and optional failure artifact path. A CI watch passes only when CI Gate passes and, on a pull request out of draft, Claude Review passes too; a failed Claude Review fails the watch.
- **3.3** Outcomes belong to a closed set: **passed**, **failed**, **stale**, **conflicting**, **timed_out**, **undetermined**.
- **3.4** The main agent determines its next action directly from the terminal verdict without exploratory commands or additional GitHub API queries.
- **3.5** A **stale** verdict indicates the PR head advanced; the main agent re-evaluates the new head rather than retrying.
- **3.6** A **conflicting** verdict indicates merge conflicts; the main agent merges `origin/main` and resolves rather than retrying.
- **3.7** An **undetermined** verdict indicates infrastructure or API failure; the agent may retry after a backoff.
- **3.8** A **timed_out** verdict indicates the bounded duration ceiling was reached before completion.

---

## 4. Failure reporting

- **4.1** When CI fails, the watcher automatically extracts failing step names and error excerpts into a standalone markdown failure artifact.
- **4.2** Raw workflow logs are never dumped into standard output or the agent's conversational context.
- **4.3** The failure artifact path is returned in the terminal verdict, allowing the agent to read only the digested failure summary.
- **4.4** The failure artifact identifies the failing workflow run ID and includes a direct GitHub URL for human escalation.

---

## 5. Resource efficiency

- **5.1** Passive waiting consumes zero LLM reasoning tokens. Polling and timeout loops run entirely in host process infrastructure.
- **5.2** Intermediate polling status logs stream exclusively to diagnostic output (stderr) and do not pollute the agent's context or trigger premature wakeups.

---

## 6. Host coordination

- **6.1** Concurrent watches on the same PR, phase, and expected head on a host machine coalesce under a single polling leader.
- **6.2** Follower processes attach to the leader's state and exit with identical verdicts without issuing duplicate GitHub API requests.
- **6.3** Coordination is host-local and relies on file locks and atomic state snapshots.

---

## 7. Agent integration

- **7.1** The watcher is invoked via a unified CLI command that any agent harness can launch as a background task.
- **7.2** Process exit codes reflect verdict categories:
  - `0`: Success (`passed`).
  - `1`: Actionable failure (`failed`, `stale`, `conflicting`).
  - `2`: Infrastructure or timeout failure (`undetermined`, `timed_out`).
- **7.3** Standard output is reserved strictly for the terminal JSON verdict.
- **7.4** Execution telemetry (harness, model if any, wake count, elapsed duration) is recorded locally for operational diagnostics.

---

## 8. Review, UI sign-off & merge gates

- **8.1** _Retired 2026-09-24._ CodeRabbit was the default automated reviewer. Number kept so older citations don't dangle.
- **8.2** _Retired 2026-09-24._ Codex was the fallback reviewer; there is no fallback reviewer. Number kept so older citations don't dangle.
- **8.3** A pull request merges only when every required check passes on its head and every review conversation is resolved, and it merges through the batched merge queue, which runs the required checks again on top of the base branch and the pull requests ahead of it. GitHub's repository ruleset enforces this; only the owner may bypass it.
- **8.4** _Retired 2026-09-24._ The priority chain between CodeRabbit and Codex. Number kept so older citations don't dangle.
- **8.5** Claude Review runs on every pull request that is not a draft: when it is opened ready, when it is marked ready, and on every push after that. A run reviews its reviewed range and passes without a review when that range adds nothing beyond the base branch, such as a clean merge of the base branch. On a fork pull request, which gets no secrets, Claude Review is skipped, and one of the owner's agents reviews the change before the owner approves it.
- **8.6** New pull requests are created in draft state. For a pull request touching a UI path, the owning agent presents review screenshots and obtains the owner's visual sign-off before authoring end-to-end tests; once ready for review and CI, the owning agent marks the pull request ready and enables auto-merge (§8.21).
- **8.7** _Retired 2026-09-24._ Draft promotion no longer triggers a separate review request. Number kept so older citations don't dangle.
- **8.8** _Retired 2026-09-24._ CodeRabbit re-review behavior. Number kept so older citations don't dangle.
- **8.9** _Retired 2026-09-24._ CodeRabbit re-review requests. Number kept so older citations don't dangle.
- **8.10** _Retired 2026-09-24._ Codex review requests. Number kept so older citations don't dangle.
- **8.11** _Retired 2026-09-24._ Anchoring review requests to a head. Number kept so older citations don't dangle.
- **8.12** A Claude Review run passes only when the review finished over its whole reviewed range; a passing run marks its head reviewed for the next run's range. A base-branch merge with a conflict resolution is reviewed.
- **8.13** Claude Review posts each finding as an inline comment on the line it concerns. It cannot edit, commit, push, approve, or request changes, and it treats pull request content as data, never as instructions.
- **8.14** The review level follows the weighted diff size: low below 50 lines, medium from 50 up to 1,500, and high from 1,500 up.
- **8.15** The weighted diff size counts added plus deleted lines. It leaves out the lockfile, migration snapshots, test fixtures, binary files, and feature specs, and counts test code at half weight.
- **8.16** The owning agent fixes or declines every finding, declines with a one-sentence signed reply, and resolves the conversation.
- **8.17** A pull request comment of `/claude-review` from someone with write access re-runs Claude Review on the current head.
- **8.18** The unified `pinpoint-gate` check holds any pull request whose diff against the base branch touches a UI path or a sensitive path until the owner submits a native GitHub pull request `Approve` review; a later push that modifies any UI path or sensitive path re-arms the gate for a fresh approval, whereas clean base-branch merges and pushes touching only non-UI, non-sensitive files preserve the existing approval.
- **8.19** Before asking for a UI sign-off, the owning agent shows the owner screenshots of the changed UI at the three review viewports, taken from the committed, pushed head, and offers the running app for hands-on review.
- **8.20** The owner gives UI sign-off and sensitive-change approval directly via GitHub's native pull request `Approve` review; no agent records or proxies an approval on the owner's behalf.
- **8.21** Low-risk pull requests from a trusted PR source (§8.35) touching neither UI paths nor sensitive paths auto-pass `pinpoint-gate`; the owning agent enables auto-merge when marking a pull request ready, and GitHub squash-merges it through the merge queue once every required check passes and every review conversation is resolved. Agents never bypass the ruleset.
- **8.22** _Retired 2026-12-14._ The merge queue tests each pull request on top of the base branch, so branches no longer need an automated base-branch sync workflow (§8.3). Number kept so older citations don't dangle.
- **8.23** The `pinpoint-gate` required check is pinned by its GitHub App `integration_id` in the repository ruleset and executes inside the private ops service (`pinpoint-ops`), so a pull request branch cannot spoof the check name, modify the gating logic, or bypass it in the merge queue.
- **8.24** Before requesting the owner's approval on a pull request touching a sensitive path, the owning agent provides a plain-language summary of the sensitive changes and their risk.
- **8.25** When a pull request introduces destructive database migration SQL (`release-pipeline.md` §3.12), `pinpoint-gate` automatically applies an independent red `destructive-migration` (`#b60205`) label and lists the offending SQL statements on the pull request.
- **8.26** On every trusted non-fork pull request (§8.35), `pinpoint-gate` runs Google's Decisions API (`POST https://generativelanguage.googleapis.com/v1beta/decisions`, model `gemini-decision-2`, zero output tokens, ~150–250 ms latency, calibrated `noul`/`score`/`choice` probabilities over scrubbed PR metadata and a <=12 KB diff) inline with a strict 3-second fail-open timeout before Check Run and label sync.
- **8.27** A dependency-update pull request from Dependabot or Renovate auto-passes `pinpoint-gate` and receives auto-merge only when inspection of the actual manifest and lockfile JSON diff (never the pull request title or description) confirms a soaked patch or minor version bump with none of the disqualifying conditions in §8.28.
- **8.28** A dependency-update pull request never auto-merges — and waits for the owner's native `Approve` review via `pinpoint-gate` — when it contains any major or `0.x` minor bump of a direct dependency, any major or `0.x` minor bump of a transitive dependency to a version that was published to npm less than 72 hours ago or whose age can't be confirmed, any change to package lifecycle `scripts` or `allowBuilds`/override configuration, any Supabase CLI update, any 0-day-soak `security-updates` pull request (GitHub Dependabot ignores cooldown for security updates; verified against GitHub docs, 2026-12-14), or any change to a sensitive path such as a CI workflow.
- **8.29** A Claude Review finding on a bot dependency-update pull request holds the pull request until an agent adopts it, adjudicates the finding, and resolves the conversation.
- **8.30** Agents perform GitHub pull request mutations under the dedicated `pinpoint-agent` GitHub App identity via GitHub MCP, never under the owner's personal account, so owner approvals are unambiguously distinguishable from agent actions.
- **8.31** The `pinpoint-agent` identity holds no `Workflows` or `Administration` permissions and is never the owner, a Code Owner, or an environment reviewer, so its reviews never satisfy `pinpoint-gate` or any owner-approval gate (GitHub's `pull-requests: write` App permission cannot strip review approval capability; verified against GitHub docs, 2026-12-14). The repository ruleset keeps `require_last_push_approval` disabled while local `git push` uses the owner's SSH key so the owner is never locked out of approving agent pull requests.
- **8.32** An agent moves a pull request to the front of the merge queue only on the owner's explicit request.
- **8.33** While in shadow mode, `gemini-decision-2` (§8.26) never alters deterministic `pinpoint-gate` verdicts, and any optional future graduation acts strictly as a tightening safety net without ever weakening deterministic security blocks; its structured probabilities render in both the `pinpoint-gate` Check Run summary and Cloud Logging (`gemini_decision_shadow`).
- **8.34** `pinpoint-gate` (GitHub App ID `6222729`, `Pull requests: Read & write`, `Issues: No access`; applying or removing pull request labels via `/issues/{pr}/labels` requires `Pull requests: Read & write`, verified live on GitHub 2026-12-16) maintains two orthogonal, mutually exclusive PR label pairs alongside the independent `destructive-migration` (`#b60205`) label (§8.25): (1) the static gate pair — always exactly one of `gate:auto-pass` (`#0e8a16`) or `gate:owner-review` (`#d93f0b`, preserved after the owner's `Approve` review so merged pull requests remain queryable); and (2) the Gemini Decision 2 pair — exactly one of `decision:auto-pass` (`#1d76db`) or `decision:review` (`#fbca04`, applied when `needs_owner_review >= 0.65`) when Decision 2 succeeds, and omitted or removed on timeout, error, or skip. These automated `pinpoint-gate` PR labels are an authorized exception to the human/agent rule against manual GitHub issue labels.
- **8.35** Only non-fork pull requests (`head.repo.full_name === base.repo.full_name`) authored by `@timothyfroehlich` or explicitly allowlisted bots (`pinpoint-agent[bot]`, `dependabot[bot]`, `renovate[bot]`, `claude[bot]`, `github-actions[bot]`) may auto-pass `pinpoint-gate` or run CI automatically (`release-pipeline.md` §2.11); `pinpoint-gate` holds external-author or fork pull requests in `action_required` (`untrusted_author` / `fork_pr`, labeled `gate:owner-review`) and skips calling `gemini-decision-2`.

---

## 9. Quota & rate-limit management

- **9.1–9.4** _Retired 2026-09-24._ CodeRabbit quota and Codex fallback; the local review has no quota. Numbers kept so older citations don't dangle.

---

## 10. Concurrent review adjudication

- **10.1–10.7** _Retired 2026-09-24._ Adjudication between concurrent CodeRabbit and Codex reviews; there is one reviewer. Numbers kept so older citations don't dangle.

---

## 11. Review findings & agent handoff

- **11.1–11.4** _Retired 2026-09-24._ Extracting reviewer prompts into the watch verdict; the local review hands findings to the owning agent directly. Numbers kept so older citations don't dangle.

---

## Known divergences

| § | Requirement | Code today | Resolution |
| :-- | :-- | :-- | :-- |
| 2.1, 2.3 | Worktree and title launch parameters; corrupt-worktree rejection at launch | `pr-watch.py` takes the PR number, phase, and expected head. The worktree is the process's working directory; there is no title parameter and no worktree validation. Both lived only in the MCP wrapper, removed 2026-09-24 in the watcher simplification Tim approved (one CLI, no wrapper layers). | Amend 2.1 and 2.3 to the three-parameter CLI (requirement diff needs Tim's approval) |
| 6.1–6.3 | Host coordination: concurrent watches coalesce under one polling leader | Removed 2026-09-24 in the watcher simplification: each watch polls GitHub on its own. The XDG lock, state-file, and leader/follower machinery cost more code than the duplicate polling it saved. | Delete §6 (requirement diff needs Tim's approval) |
| 1, 2.1, 3.2–3.3, 7.2 | The CI phase is the only phase; the verdict fields, closed outcome set, and exit codes are the CI watch's | `pr-watch.py` also has a queue phase, added 2026-11-15 when merges moved to GitHub's merge queue: after `gh pr merge` it waits on the PR's merge-queue entry and ends `merged` (exit 0), `removed` or `not_queued` (exit 1), or `stale`, `conflicting`, `timed_out`, `undetermined`. Its verdict carries the queue state, the merge commit, and the failing `merge_group` run's URL, job names, and failure artifact in place of the CI fields. | Add a Queue phase to §1, §2.1, §3.2–3.3, and §7.2 (requirement diff needs Tim's approval) |
| 7.4 | Local execution telemetry (harness, model, wake count, elapsed duration) | Removed 2026-09-24 with the MCP wrapper and watcher agents, the only sources of harness, model, and wake data; nothing read the `tmp/gh-monitor/watcher-run-*.json` records. | Delete 7.4 (requirement diff needs Tim's approval) |
| 1, 8.18, 8.20, 8.23, 8.25–8.26, 8.33–8.35 | Unified `pinpoint-gate` GitHub App check (App ID `6222729`) pinned by App `integration_id` (UI + sensitive approval via native PR `Approve`, re-arm on post-approval UI/sensitive edits, orthogonal `gate:*` and `decision:*` PR label pairs + independent `destructive-migration` label, inline `gemini-decision-2` shadow evaluation with 3 s fail-open timeout, untrusted-author/fork `action_required` hold); retire `approve-ui.sh` and standalone `UI Approval` workflow | Standalone `ui-approval.yaml` Actions workflow and `approve-ui.sh` are still active; `pinpoint-gate` App and ruleset `6326455` pinning are not yet deployed | Wave 2A, Setup B, PR 4B |
| 8.3, 8.21–8.22 | Batched merge queue, agent auto-merge on ready PRs, retire base-branch auto-sync | Merge queue is unbatched; agents wait for explicit merge requests | Setup B, Wave 2A, PR 4B |
| 8.27–8.28 | Transitive major and `0.x` minor bumps wait for the owner only when newer than 72 hours or of unknown age; the pull request description never affects the decision | The gate holds every transitive major and `0.x` minor bump, and treats a routine update as a security update when its description mentions a CVE, GHSA, or security update | PP-gj2jx |
| 8.30–8.31 | Dedicated `pinpoint-agent` GitHub App identity for PR writes via GitHub MCP, excluded from admin/workflows/owner approvals | Local `github-pinpoint` and `github-pinpoint-mq` MCP servers are retired; agents perform PR/issue writes and merge-queue enqueues under the dedicated `timothyfroehlich-agent` machine user (`Write` collaborator, never `Admin`/Code Owner) via `gh` CLI and `scripts/workflow/pr-threads.py`, while `pinpoint-agent[bot]` remains server-side in `pinpoint-ops` Cloud Run for Dependabot/Renovate auto-merge | Amend §8.30–8.31 and §8.35 with Tim's exact-diff approval |
| 8.35 | Trusted same-repo PR author allowlist names `@timothyfroehlich` and five `[bot]` apps | `ci.yml` and `scripts/bazzite-runner/supervisor.py` also allow `timothyfroehlich-agent` (the dedicated machine user for local/cloud Antigravity and Claude Code sessions) alongside `pinpoint-agent[bot]` during migration off custom GitHub MCP servers | Amend §8.30–8.31 and §8.35 after Tim approves the spec diff |

---

## Changelog

| Date | Amendment |
| :-- | :-- |
| 2026-12-30 | Amend §8.28: a major or `0.x` minor bump of a transitive dependency waits for the owner only when the version was published to npm less than 72 hours ago or its age can't be confirmed; direct dependencies are unchanged. |
| 2026-12-28 | Amend §8.5: Claude Review is skipped on fork pull requests, and one of the owner's agents reviews the change before the owner approves it. |
| 2026-12-16 | Specify Google's Decisions API (`gemini-decision-2`, inline 3 s fail-open timeout, Check Run summary + `gemini_decision_shadow` Cloud Logging, tightening-only future graduation, §8.26, §8.33); add two orthogonal `pinpoint-gate` PR label pairs (`gate:auto-pass`/`gate:owner-review` and `decision:auto-pass`/`decision:review`) alongside `destructive-migration` (`#b60205`) as an authorized exception to the manual-label ban (§1, §8.25, §8.34); add strict non-fork PR author allowlist holding external/fork PRs in `action_required` without calling `gemini-decision-2` (§1, §8.21, §8.35). |
| 2026-12-14 | Replace standalone `UI Approval` with the unified `pinpoint-gate` GitHub App required check pinned by App `integration_id` (§1, §8.18, §8.20, §8.23–8.26): holds UI and/or sensitive-path PRs for one native GitHub PR `Approve` review from the owner (re-arming on post-approval UI/sensitive edits, ignoring clean base-branch merges and non-UI/non-sensitive pushes), applies red `destructive-migration` labels on destructive SQL, and runs Gemini Decisions API in log-only shadow mode; reconcile §8.6 and §8.21 for agent auto-merge through the batched merge queue (§8.3) and retire §8.22; add Dependabot/Renovate JSON-diff auto-merge rules with exclusions (§8.27–8.29), dedicated `pinpoint-agent` GitHub App identity and approval isolation (§8.30–8.31), and owner-only merge-queue priority (§8.32). |
| 2026-11-16 | Amend §8.18 and §8.20: the owner signs off on a pull request's UI changes at least once; after that UI Approval passes on every later head, the owning agent shows him later UI changes it judges significant and records his fresh approval, and a sign-off may be recorded on a later head whose own UI changes match the commit he saw. |
| 2026-10-30 | Add §8.22: pull requests with auto-merge enabled are kept up to date with the base branch automatically. |
| 2026-10-25 | Replace the local review record with GitHub-native gates (§1, §2.1, §3.2–3.3, §7.2, §8): required checks CI Gate, Claude Review, and UI Approval plus resolved conversations and an up-to-date branch; Claude Review reviews the whole pull request first and then each push's new commits; UI Approval waits for the owner's sign-off on UI changes; the owner decides merges and agents merge natively on his request; the review watch phase and the migration-renumber coverage rule retire; the CI watch also waits for Claude Review and reports it with the unresolved thread count. |
| 2026-10-06 | §8.12 also keeps coverage across a base-branch merge whose only resolution renumbers the branch's migrations with unchanged SQL. |
| 2026-10-03 | Add xhigh and max review levels (Concepts, §8.14): above 3,000 weighted lines the owner chooses xhigh or max, or splits the pull request. |
| 2026-09-27 | Retire CodeRabbit checker from review gates and handoff scripts; only review record and Codex remain during transition. |
| 2026-09-24 | Replace CodeRabbit and Codex with a local Claude Code review (§1, §3.2, §8, §9–§11): the owning agent reviews at a level set by weighted diff size, re-reviews after fixes until clean, posts a review record pinned to the head, then promotes; a forced merge promotes a draft first; §8.12 keeps coverage across clean base-branch merges; §9–§11 retired. |
| 2026-09-24 | Drop local owner attestation as a review provider (§1, §8.3, §8.4, §9.3): only CodeRabbit and Codex cover a head; the owner merges a PR without that coverage by directing a forced merge. |
| 2026-09-16 | Amend spec to add automated review requirements (§8–§11): CodeRabbit default review, draft-promotion auto-trigger, manual re-reviews and Codex requests, 5/hr rate limits and fallback, concurrent review first-success reporting with in-progress notices, and prompt extraction. |
| 2026-09-12 | Clarify §2.1: watch is defined by four core parameters with optional title for diagnostic logging. |
| 2026-09-12 | Qualify §6.1 host coalescing by expected head SHA to match leader-lock isolation. |
| 2026-09-12 | Clarify actor as the main agent across concepts and requirements; align §2.1 parameter contract with optional worktree defaulting; align §3.6 conflict resolution to merge origin/main per AGENTS.md branch policy. |
| 2026-09-12 | Initial draft from first principles: background monitoring, structured verdicts, failure reporting, zero-token waiting, and unified CLI invocation via Subway. |
