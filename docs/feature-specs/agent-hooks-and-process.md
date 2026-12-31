# Agent Hooks & Process — Feature Spec

**Status: draft.**

**What this document is.** The requirements for the hooks, guards, permissions, instructions, and host process automation that govern AI coding agents working on PinPoint across the repository, personal dotfiles, and installed plugins. No implementation detail — scripts, hook adapters, and harness configs carry that. It describes the intended final state only; where Claude Code, Antigravity, the repository, dotfiles, Huddle, or agent memories differ today lives solely in the Known divergences table. Each requirement is numbered for citation. When configuration and spec disagree, either the configuration is fixed or this document gets amended — never silently neither.

**Related records.** `AGENTS.md`, `docs/feature-specs/pr-lifecycle-monitoring.md`, `docs/feature-specs/release-pipeline.md`, `docs/NON_NEGOTIABLES.md` (`CORE-SEC-010`), `dotfiles` skill, `huddle` skill, `crabbox` skill, `spec-driven-development` skill.

---

## 1. Concepts

Ten independent nouns.

- **Harness** — an interactive AI coding client run against repositories on Tim's machines: **Claude Code** and **Antigravity**. Each harness has its own hook events, payload schema, sandbox, and permission mechanism, but enforces the same behavioral rules.
- **Configuration scope** — the ownership layer where a rule, hook, or tool belongs: **global** (portable personal process and rules in dotfiles), **machine** (host-specific in dotfiles, such as 16 GB Mac guards or launchd services), **machine-local** (untracked per-host harness settings), **repository** (PinPoint codebase truth and anything CI or remote cloud agents require), or **plugin** (an independently versioned bundle installed into each harness).
- **Guard** — a blocking check that prevents a forbidden or unsafe action before it executes, or prevents an invalid commit or push. A guard is either a **hard block** (denied unconditionally) or a **confirmation gate** (requires explicit human approval).
- **Nudge** — a non-blocking, fail-open reminder injected into agent context at a lifecycle boundary. A nudge never blocks a tool call or fails a session start.
- **Hook** — a lifecycle handler triggered by a harness event (session start, prompt or invocation, pre-tool, post-tool, compaction, worktree create/remove, stop) or by Git (pre-commit, pre-push, post-commit, post-checkout, post-merge).
- **Permission rule** — a harness-native allow, ask, or deny rule over tool calls or shell command prefixes. Acts as an accident speed bump alongside guards, not a security boundary against shell indirection.
- **Compute offload** — running heavy validation suites (integration, Supabase integration, smoke, E2E, full unit runs, or DB resets) remotely on Bazzite against the local uncommitted tree via Crabbox instead of competing for the Mac's 16 GB RAM.
- **Worktree stack** — the full local Supabase stack that belongs to one linked Git worktree and starts only when work there needs it. _Replaced "Worktree slot" on 2026-12-30: the Supabase CLI now assigns the ports a slot used to allocate._
- **Huddle** — the per-repository inter-session coordination channel stored in Beads, enabling parallel sessions across harnesses to announce scope, read recent merges and active branches, and filter their own echoes.
- **Prototype mode** — an opt-in, local-only UI/UX exploration state marked at the worktree root that relaxes presentation rigor while blocking commits and pushes until cleaned up.

---

## 2. Scope ownership & instruction hygiene

- **2.1** Personal workflow, local multi-session agent process, cross-repo safety guards, communication norms, shared skills, toolchain pins, Husky initialization, and the Huddle trusted-repository registry live in dotfiles; PinPoint holds codebase truth, domain/feature specs, and anything required by CI or remote cloud agents (which do not have access to private dotfiles).
- **2.2** Host-specific guards and services — the 16 GB Mac memory-pressure gate, Crabbox offload config, Mac shell startup, the Mac Huddle leader service, and scheduled orphan worktree reclamation — live in the macOS dotfiles package so Linux hosts and CI never receive laptop-only guards.
- **2.3** Machine-local harness settings (credentials-adjacent config, host-local sandbox overrides, UI preferences, plugin caches) stay untracked outside dotfiles and free of contradictory or duplicate rules.
- **2.4** Behavioral rules that apply to both harnesses live in shared `AGENTS.md` files (global or repository-level), and both harnesses auto-import the global shared instructions automatically; per-harness wrappers (`CLAUDE.md`, `GEMINI.md`) hold only harness-specific mechanics (tool names, UI commands, local settings caveats).
- **2.5** Every always-loaded rule file stays under Antigravity's 24,000-byte per-file limit (measured after includes expand) so neither harness silently truncates instructions; detailed procedures and repo-specific exceptions (such as spec-PR self-merge in the `spec-driven-development` skill) live in on-demand skills rather than always-loaded rules.
- **2.6** Global shared instructions carry Tim's cross-harness collaboration and Git norms: ask questions in prose rather than using any harness's interactive question-widget tool (`AskUserQuestion`, `ask_question`), keep replies short with one bold question placed last, close code-tied Beads only after the PR merges, prototype new or restructured UI visually before implementation (feeding into the UI sign-off gate), never modify `main` directly without explicit permission unless a repository or skill declares a standing exception, and keep every repository's root checkout on pristine, up-to-date `main` (all work in linked worktrees).
- **2.7** Custom skills live in the shared dotfiles skills directory (global) or the repository skills directory (project) and are discovered by both harnesses without duplicate copies; third-party skills install directly into the shared global skills directory without polluting tracked repositories.
- **2.8** Tracked dotfiles and repository hook configurations never contain literal secrets or tokens.
- **2.9** The global toolchain manager pins shared runtime tools (`node`, `python`, `bd`, `dolt`, and project-idiomatic `pnpm`), fails closed rather than auto-downloading during agent or hook execution, and pre-trusts owned repository roots and Antigravity's worktree root so freshly created worktrees never fail with trust errors.
- **2.10** Dotfiles packages are validated in worktrees using a disposable simulation target and deployed only from the canonical dotfiles checkout so home-directory symlinks never point into temporary worktrees.

---

## 3. Harness parity & failure posture

- **3.1** Claude Code and Antigravity enforce the same behavioral guards, confirmation gates, workflow nudges, Beads attribution, and Huddle coordination, adapting only event mapping and payload/response format to each harness's native contract. Third-party harness-specific plugins (such as `security-guidance` and `typescript-lsp`) sit outside the parity requirement.
- **3.2** Shared guard logic lives in a single authoritative module invoked by thin per-harness adapters rather than duplicated rule tables that drift apart.
- **3.3** Security and safety guards fail closed: when a guard cannot load its rule module, receives malformed input, or throws unexpectedly, it blocks the tool call rather than silently allowing it.
- **3.4** Workflow nudges, diagnostic checks, and the host memory-pressure gate fail open: an error or timeout in a nudge or resource probe never wedges a session or stalls startup.
- **3.5** Every hook that calls external tools or reads state outside memory runs under a bounded timeout shorter than the harness's hook timeout so a slow dependency degrades cleanly instead of causing the harness to discard all hook output.
- **3.6** Hooks use only current, non-deprecated harness response fields (such as Antigravity's `systemMessage` instead of deprecated `ephemeralMessage`) so injected context and tool decisions remain reliable across harness updates.

---

## 4. Command, repository & production safety guards

- **4.1** Shell-command guards block `grep` and `find` in command position across both harnesses and direct the agent to `rg` and `fd`.
- **4.2** Shell-command guards block permission and ownership mutations (`chmod`, `chown`, `chgrp`, and `git update-index --chmod`) and direct the agent to ask Tim to run them.
- **4.3** Shell-command guards block system-wide destructive or cross-session commands: `shutdown`, `reboot`, `mkfs`, `pkill`, `killall`, `supabase db push`, `supabase projects delete`, `supabase stop --all`, and `gh issue|repo delete`.
- **4.4** Shell-command guards block `psql` invocations targeting any non-local host, expanding inline and environment variables before checking, while allowing local database connections.
- **4.5** On the 16 GB Mac, shell-command guards hard-block local `preflight` invocations and direct the agent to run `pnpm run check` locally and offload heavy test suites to Crabbox (with CI covering full preflight on push).
- **4.6** Local Supabase MCP runs in `--read-only` mode and local production write credentials are removed; as defense in depth (`CORE-SEC-010`), every prod-mutating Supabase CLI verb beyond `db push` (`db reset`, `db remote commit`, `migration repair`, `branches delete`) and any prod-mutating Supabase MCP write tool (if ever enabled) requires explicit human confirmation that cannot be permanently bypassed by a cached "Always Allow" click where the harness supports non-cacheable prompts, while read-only Supabase inspection tools stay unprompted.
- **4.7** Both harnesses block merge channels that bypass the merge queue or required checks — `gh pr merge --admin`, `gh pr update-branch --rebase`, raw GitHub API merge calls, and raw `pending_deployments` approvals — and block `gh pr checkout` / `gh pr co` / `gh co` so worktrees are never stranded on throwaway branches; enabling auto-merge on a pull request through the `pinpoint-agent` GitHub MCP is allowed.
- **4.8** Destructive Git history and filesystem commands (`rm -rf`, `docker rm`, `docker volume rm`, `kill`, `git rebase`, `git reset --hard`, `git clean`, `git branch -D`, `git push --force`) require explicit human confirmation across both harnesses.
- **4.9** Switching branches or detaching HEAD in PinPoint's root checkout is blocked before execution by a pre-tool guard in both harnesses and alarmed after execution by a Git `post-checkout` hook; file restores (`git checkout -- <paths>`, `git restore`) and branch switches inside linked worktrees remain allowed.
- **4.10** Routine safe PinPoint workflow commands — `pnpm run dev:stop`, `pr-screenshots.mjs`, `pr-watch.py`, `worktree_reap.py`, `crabbox-slot`, and read-only `gh` inspection commands — remain frictionless without prompting on safe invocations.
- **4.11** In both harnesses, agents perform GitHub pull request and issue writes through the `github-pinpoint` MCP server under the dedicated `pinpoint-agent` GitHub App identity; read-only `gh` commands remain unprompted under a read-only token, while mutating `gh` commands require explicit confirmation.
- **4.12** Both harnesses hard-block agents from promoting or rolling back a production Vercel deployment, mutating production Vercel configuration, applying migrations to the production database, or marking a production migration as applied, reinforcing local production credential removal (`release-pipeline.md` §3.27–§3.28).

---

## 5. Resource & host-capacity protection (16 GB Mac)

- **5.1** Before executing a heavy local runner (`pnpm run build`, `test:integration`, `test:integration:supabase`, `smoke`, `e2e*`, `playwright test`, or `vitest run` not positively confined to the cheap `unit` project or `src/test/unit/`), a pre-tool gate checks macOS memory pressure and available RAM.
- **5.2** The memory-pressure gate uses macOS kernel pressure level (`1` normal, `2` warning, `4` critical) and available RAM (`free + inactive`): critical pressure or `< 800 MB` free hard-blocks immediately; warning pressure or `800 MB–2 GB` free polls every 10 seconds for up to 5 minutes before hard-blocking; normal pressure with `>= 2 GB` free proceeds immediately. Swap used is informational only and never blocks.
- **5.3** Passing an inline `FORCE_MEM_PRECHECK=skip` override bypasses the memory probe for that single command and surfaces a Crabbox offload reminder whenever the command has a Crabbox job equivalent and Crabbox is installed.
- **5.4** When the memory-pressure gate blocks or reminds on a command with a Crabbox equivalent, it names the exact `crabbox-slot job run <job>` command(s) and instructs the agent to split mixed unit-and-integration Vitest runs.
- **5.5** The memory-pressure gate and host concurrency slots pass through transparently in CI and on non-macOS hosts.
- **5.6** Expensive local PinPoint commands share host-wide concurrency slots on macOS (1 heavy slot for static checks, full unit suite, builds, integration, E2E, and screenshots; 2 dev slots for Next.js dev servers) and exit cleanly with offload guidance if waiting exceeds the timeout.
- **5.7** Parallel orchestration on the 16 GB Mac stays within strict local concurrency limits: at most two executors running local work at once, at most one dev server and Supabase stack active at a time (stopped immediately when done), and no executor brief requests local `pnpm run test` or `pnpm run build` (full unit, integration, E2E, and DB-reset suites route through `crabbox-slot` in the background).

---

## 6. Git & worktree lifecycle

- **6.1** PinPoint's root checkout stays permanently on pristine, up-to-date `main` and is treated as read-only; all branch work happens in linked worktrees.
- **6.2** Fresh worktrees start from current `origin/main`: the Mac background Huddle service fast-forwards the clean root checkout every 60 seconds, and harnesses with a native worktree-create hook also fetch `origin/main` first (falling back to local `HEAD` offline) and roll back partial state if setup fails.
- **6.3** On every branch checkout in a linked worktree, the Git `post-checkout` hook installs the project's locked dependencies; a worktree gets no Supabase ports, config, or stack until its full stack is first started.
- **6.4** Explicit worktree removal runs the unified teardown script, which destroys the worktree's stack and its data, then removes and prunes the Git worktree.
- **6.5** A scheduled Mac host job periodically destroys worktree stacks whose worktree directory is already gone from disk, so worktrees deleted directly by Antigravity, subagents, or crashes never leak resources; it never touches Crabbox runner stacks.
- **6.6** Live worktrees still on disk are never deleted automatically in the background; they are reclaimed explicitly after merge (`--apply --branch <branch>`) and audited by a dry-run `SessionStart` nudge in both harnesses at most once every 6 hours (never reporting unreadable GitHub or Docker state as zero).
- **6.7** The Git `pre-commit` hook blocks direct commits to `main`, blocks commits while prototype mode or disposable prototype routes exist, runs `lint-staged`, typecheck, and format checks, and runs the Beads `pre-commit` hook without force-staging Beads exports.
- **6.8** The Git `pre-push` hook runs the Beads `pre-push` hook and performs a bounded, non-blocking Dolt remote push in embedded mode (skipping server mode); the Git `post-merge` hook runs the Beads `post-merge` hook.
- **6.9** Starting a worktree's full stack uses ports assigned by the Supabase CLI and writes that worktree's environment file from the addresses the stack reports.
- **6.10** A worktree keeps the same stack and data across branch switches and renames until the worktree is removed or its stack is deliberately destroyed.
- **6.11** A worktree stack runs on the machine that holds the worktree; Bazzite's Docker hosts only Crabbox runner stacks. The Supabase CLI's per-worktree stacks cannot run on another machine's Docker (verified with CLI 3.8.0, 2026-12-30; re-verify before revisiting).
- **6.12** Every checkout shares one committed Supabase config file with no fixed ports; CI and Crabbox set the fixed ports they need from outside that file.
- **6.13** Each linked worktree's Next.js dev server uses its own port, chosen when first needed and then kept, and sign-in links and emails from that worktree's stack point at that port.
- **6.14** A worktree is never created inside another linked worktree, and teardown refuses to remove a worktree that contains another one.

---

## 7. Workflow nudges & context injection

- **7.1** On interactive session start (skipping dispatched subagents), a chores hook queries the `weekly-chore` bead with a short timeout and injects a one-line nudge only when the bead is past its `defer_until` timestamp and neither `in_progress` nor `closed`.
- **7.2** On session start in both harnesses, a guard-stack canary inspects the active harness's configuration and warns loudly if any wired hook script is missing from disk or any required merge-deny or prod-Supabase-ask rule has been dropped.
- **7.3** On session start and on every user turn while a worktree's `.prototype-mode` marker exists, a hook injects a compact reminder of prototype-mode rules and the active design question so the mode survives compaction and restarts.
- **7.4** After a `git commit` whose cumulative branch diff against `origin/main` touches a UI path (sharing the same path list as the `pinpoint-gate` UI check), a non-blocking nudge in both harnesses reminds the agent to capture screenshots at the three review viewports and obtain Tim's visual sign-off before E2E work.
- **7.5** There is no post-push local-preflight reminder, no orphaned Tone reminder hook, and no `i-have-adhd` plugin hook; post-push verification relies on CI and Crabbox offload (§4.5, §5.7).
- **7.6** On session start (and compaction where supported), Beads context priming (`bd prime`, which includes persistent Beads memories) runs automatically in both harnesses — natively via the Beads plugin in Claude Code and via a thin `SessionStart` `systemMessage` wrapper in Antigravity.
- **7.7** Antigravity injects a concise AI memory lookup reminder once at `SessionStart` using `systemMessage` (never on every invocation) so Antigravity remembers to check Claude's auto-memory store without paying per-turn token overhead; Claude Code needs no equivalent because it loads its own auto-memory natively.
- **7.8** Interactive-only nudges skip dispatched subagents so ephemeral subagents do not receive human-session prompts or chores nags.

---

## 8. Inter-session coordination (Huddle)

- **8.1** Huddle hooks ship via a single shared plugin installed in both harnesses and activate only inside repositories listed in the personal trusted-repository registry whose remote matches the configured GitHub remote; everywhere else they exit silently.
- **8.2** On session start in a registered repository (excluding subagents), Huddle injects the local git work digest (recent merges to `main` and active branches, computed locally without network or LLM calls), recent coordination activity, and — when the session is unregistered — an identity registration notice derived from the workspace label, bead, or task.
- **8.3** On subsequent turns (and throttled post-tool checks in Claude Code), Huddle polls the active daily bead's comments, filters out the session's own em-dash-signed posts, and emits a bounded quiet-session nudge when a session has gone silent long enough that added scope might be unreported.
- **8.4** After a PR is created via either the `gh pr create` CLI or a GitHub MCP tool in either harness, a fail-open post-tool hook automatically announces `Opened PR #N` (with bead ID and title when available) to the active daily bead once per PR.
- **8.5** Dispatched subagents are excluded from Huddle session-start/poll injection and are refused identity registration so they can never overwrite a parent session's attribution; a session ID already registered to one name cannot be silently rebound without `--force`.
- **8.6** A background host service (not any agent hook) owns periodic Git fetches, fast-forwarding clean canonical checkouts on `main`, Beads Dolt push/pull sync, posting `Merged PR #N` announcements, and automatically closing Beads whose IDs appear in merged pull request titles (e.g., `(PP-xxxx)`) from the single designated leader machine.

---

## 9. Beads actor attribution

- **9.1** Every agent-initiated `bd` write in either harness is attributed to the session's registered Huddle name (resolved lazily at each `bd` call), falling back to the harness name (`Claude` or `Antigravity`) and never silently falling through to Tim's `git config user.name`.
- **9.2** Actor attribution does not break permission or auto-mode approval (using session environment wrapping in Claude Code and deterministic pre-tool argument injection in Antigravity).

---

## 10. Sandbox, script entrypoints & runtime environment

- **10.1** Non-interactive agent shells inherit mise's shim directory first on `PATH` via `.zshenv`, while interactive TTY shells finish with full `mise activate zsh`; interactive shells without a TTY keep shims so directory-aware tool resolution works inside captured agent environments.
- **10.2** Agent-invoked workflow scripts that touch shared host state outside a worktree (such as Huddle rotation and identity registration) are directly executable (`0755`) and invoked by direct script path with no `bash` or `python3` wrapper, so harnesses can auto-approve those exact scripts by prefix rather than widening sandbox permissions or approving arbitrary shell wrappers.
- **10.3** Where core tools legitimately access shared host state outside a linked worktree (`bd` accessing the root `.beads` database, linked-worktree Git resolving the root `.git` common dir, and `heavy-run.sh` managing host concurrency slots), each harness documents and configures the minimal required allowance without opening unrelated host paths.

---

## Known divergences

| § | Requirement | Code today | Resolution |
| :-- | :-- | :-- | :-- |
| 1, 6.7, 7.3 | Opt-in Prototype Mode (`.prototype-mode` marker, pre-commit cleanup guard, and session/turn reminder hook) | Prototype Mode (`pinpoint-prototype-mode`, `prototype-clean-guard.sh`, `prototype-mode-poll.sh`, Antigravity `session-start-prototype` / `PreInvocation` poll, and `/prototype` route scaffolding) is retired from PinPoint. | Amend §1, §6.7, and §7.3 to remove Prototype Mode in a dedicated spec-amendment PR with Tim's exact-diff approval |
| 2.1, 2.4, 2.5, 2.6 | Local/personal process lives in dotfiles; shared behavioral rules live in `AGENTS.md` auto-imported by both harnesses; every always-loaded rule file stays under Antigravity's 24 KB cap; spec-PR self-merge lives in `spec-driven-development` skill | PinPoint `AGENTS.md` is 37.5 KB (Antigravity silently truncates the bottom 13.7 KB); neither global `CLAUDE.md` nor `GEMINI.md` auto-imports `~/.agents/AGENTS.md`; behavioral rules are split across `all/.gemini/GEMINI.md`, `all/.claude/CLAUDE.md`, repo `CLAUDE.md`, and Claude memories; `all/.claude/CLAUDE.md` carries stale pre-commit, first-100-lines, and Python-subprocess rules; ask-in-prose is in `CLAUDE.md` only. | Move personal/local process into `~/dotfiles`, wire auto-imports in `CLAUDE.md` and `GEMINI.md`, move spec-PR self-merge to `spec-driven-development` skill, promote `"Shipped"` vocabulary + `issue-tracker.md` pointer to PinPoint `AGENTS.md`, and trim PinPoint `AGENTS.md` under 24 KB |
| 2.3 | Machine-local settings stay clean and non-contradictory | `~/.claude/settings.json` allows `Bash(gh pr checkout:*)` globally while PinPoint denies it, duplicates `autoMode.environment` blocks, duplicates `PINPOINT_SUPABASE_BACKEND` env vars already in `mac/.zshenv`, and still enables `i-have-adhd`. | Clean up `~/.claude/settings.json` and remove `i-have-adhd` (plus `mac/.gemini/config/skills/i-have-adhd`) |
| 3.6, 7.7 | Hooks use non-deprecated `systemMessage`; Antigravity memory reminder runs once at `SessionStart` | `all/.gemini/config/hooks.json` runs `remind-memory.cjs` on every `PreInvocation` using deprecated `ephemeralMessage`; `~/Code/huddle/lib/huddle-antigravity-adapter.cjs` also emits deprecated `ephemeralMessage`. | Move `remind-memory.cjs` to `SessionStart` and migrate both scripts to `systemMessage` |
| 5.3, 5.4 | Memory-pressure gate prints `crabbox-slot`, surfaces `FORCE_MEM_PRECHECK=skip` reminders in both harnesses, and has no dead shims | `mac/.claude/hooks/mem-precheck.sh` prints `crabbox job run` instead of `crabbox-slot job run`; `all/.gemini/config/hooks/remind-crabbox.cjs` remains as a legacy shim; Antigravity `FORCE_MEM_PRECHECK=skip` passes reminder text in `reason` on `allow` (needs verification). | Fix `mem-precheck.sh`, retire `remind-crabbox.cjs`, and verify Antigravity `skip` reminder visibility |
| 5.5, 5.6 | Host-wide macOS concurrency slots (`1` heavy slot, `2` dev slots) wrap expensive local PinPoint commands and pass through on non-macOS/CI | Repo-level `heavy-run.sh`, `agent-load.sh`, and the GNU `parallel` prerequisite were removed from PinPoint and moved to personal macOS dotfiles (`~/dotfiles/mac/`, aligning with §2.1–§2.2). | Verify dotfiles-owned macOS concurrency gating and amend any repo-specific wording on spec pass |
| 5.7 | 16 GB Mac parallel orchestration caps (max 2 local executors, 1 dev server, Crabbox for full suites) apply to both harnesses | Recorded only in Claude memories (`feedback_subagents_use_crabbox`, `feedback_one_heavy_local_process`); invisible to Antigravity. | Fold into shared global/process instructions and prune duplicate memory text |
| 6.2 | Fresh worktrees start from current `origin/main` via the 60s Mac Huddle leader fast-forwarding root `main` and a worktree-create hook fetching `origin/main` (falling back to `HEAD` offline) | Huddle's 60s Mac leader service is retired/paused; standalone `com.timothyfroehlich.pinpoint-main-ff` (`~/dotfiles`, 3-min interval) now fast-forwards root `main`, and `.claude/hooks/worktree-create.sh` prefers `refs/remotes/origin/main` over stale `HEAD` when offline fetch fails. | Amend §6.2 when Tim approves the Huddle-retirement spec pass |
| 6.3–6.5, 6.9–6.13, 10.1 | Worktree stacks start on demand with CLI-assigned ports and one committed config, keep their data across branch switches, and run on the worktree's own machine | `worktree_setup.py` still allocates a slot, ports, `config.toml`, and `.env.local` at every checkout; teardown and reclamation work on pinned `project_id`s and slots; stacks default to Bazzite's Docker through `.zshenv`; the Supabase CLI is pinned at 3.0.0. | Move to the Supabase CLI's per-worktree stacks, destroying existing worktrees' stacks before the committed config replaces their generated one; drop the remote-Supabase defaults from `mac/.zshenv` |
| 6.14 | Worktrees never nest, and teardown refuses a worktree that contains another | `.claude/hooks/worktree-create.sh` creates under the session's own directory, so a session already in a worktree nests the new one, and `worktree_cleanup.py` removes a parent together with a nested worktree's uncommitted work. | Create under the main checkout and add the teardown refusal, ahead of the stack move |
| 6.5 | A scheduled Mac host job reclaims stacks whose worktree is gone | The LaunchAgent `com.timothyfroehlich.pinpoint-worktree-orphan-reap` is linked from dotfiles but deliberately disabled (Tim, 2026-12-30), so nothing reclaims them automatically. | Re-enable it once reclamation works on worktree stacks |
| 2.6, 2.9, 3.1, 6.7, 6.8, 7.1, 7.6, 8.6, 9.1, 9.2, 10.3 | Beads (`bd`/Dolt) issue tracking, Beads Git hooks (`pre-commit`, `post-checkout`, `pre-push`, `post-merge`), `bd prime` session priming, `weekly-chore` bead lookup, Beads actor attribution hooks, and `bd` host allowances | Beads (`bd`/Dolt) is retired across PinPoint in favor of GitHub Issues + org Project #1 (`docs/agents/issue-tracker.md`); all `.husky/` Beads hooks, Beads cloud scripts (`scripts/beads-cloud-*`, `scripts/beads-compatibility.json`), Beads actor hooks (`beads-actor-env.cjs`, `antigravity-beads-actor.cjs`), `session-start-bd-prime`, `.beads/redirect` + Scotty worktree wiring, and `!.beads/**` CI paths-filter are removed, and `.claude/hooks/session-start-chores-nag.sh` now reads private GitHub Issue `advacar-dev/pinpoint-ops#7` (`Weekly Chores`, 6-hour local TTL cache) instead of `bd`. | Amend §2.6, §2.9, §3.1, §6.7–§6.8, §7.1, §7.6, §8.6, §9.1–§9.2, and §10.3 in a dedicated spec-amendment PR with Tim's exact-diff approval |
| 7.1, 7.2, 7.4 | Weekly chores nag, guard-stack canary, and post-commit UI screenshot reminder run in both harnesses | All three active workflow nudges run in both Claude Code and Antigravity (`.claude/settings.json` + `.agents/hooks.json`; prototype-mode reminder §7.3 is retired above), `verify-guard-stack.cjs` checks both manifests, and the chores nag reads private GitHub Issue `advacar-dev/pinpoint-ops#7` rather than a `weekly-chore` bead (see Beads retirement row above). | Narrowed to §7.1 Beads-to-GitHub-Issue `advacar-dev/pinpoint-ops#7` spec amendment |
| 7.5 | No post-push local-preflight reminder, no orphaned Tone reminder, and no `i-have-adhd` plugin | `.claude/hooks/preflight-reminder.sh` still runs in Claude Code (contradicting the Mac preflight block); `~/.claude/settings.json` still runs the orphaned Tone reminder; `i-have-adhd` is still enabled in Claude Code and symlinked in `mac/.gemini/config/skills/`. | Delete `preflight-reminder.sh` and its hook entry, remove the Tone hook from `~/.claude/settings.json`, and remove `i-have-adhd` |
| 8.1–8.6, 9.1, 10.2 | Huddle inter-session coordination, Huddle-named Beads attribution, and directly executable Huddle scripts | Huddle and Beads are retired across PinPoint; Beads actor hooks (`beads-actor-env.cjs`, `antigravity-beads-actor.cjs`) are removed, and PR/issue sign-offs use harness names (`—Claude` / `—Antigravity` / `—Codex`). | Amend §8, §9.1–§9.2, and §10.2 (and retire Huddle/Beads concepts) in a dedicated spec-amendment PR with Tim's exact-diff approval |
| 10.3 | Clean Antigravity allowances for shared host state outside a linked worktree (`.git` common dir; `bd` retired and `heavy-run.sh` moved to `~/dotfiles/mac/`) | Antigravity's standard sandbox blocks linked-worktree `.git` common-dir writes (`bd` is retired in PinPoint and `heavy-run.sh` / `agent-load.sh` moved to `~/dotfiles/mac/`). | Configure Antigravity's PinPoint allowance for linked-worktree `.git` and drop `bd` + repo `heavy-run.sh` from §10.3 on spec amendment |
| 4.6, 4.7, 4.10–4.12 | Local Supabase MCP `--read-only`, `github-pinpoint` MCP (`pinpoint-agent` App) for PR writes with unprompted read-only `gh`, auto-merge allowed via MCP, Vercel prod verb blocks, and `.claude/settings.json` allows for `pr-watch.py`/`worktree_reap.py`/`crabbox-slot` | Local Supabase MCP still exposes write tools; `github-pinpoint` App MCP is not yet configured; Vercel prod verbs lack hook blocks; `.claude/settings.json` omits `pr-watch.py`, `worktree_reap.py`, and `crabbox-slot` and still allows retired `approve-ui.sh` | PR 1B, PR 4B, 4C |

---

## Changelog

| Date | Amendment |
| :-- | :-- |
| 2026-12-30 | Replace the worktree slot with the on-demand worktree stack: rewrite the §1 concept, §6.3 (dependency install only; Beads hook dropped), §6.4, and §6.5; add §6.9–§6.13 (CLI-assigned ports, data kept across branch switches, same-machine stacks, one committed config, a stable dev-server port per worktree) and §6.14 (no nested worktrees); drop the remote-Supabase defaults from §10.1. |
| 2026-12-14 | Amend §4.6 (local Supabase MCP `--read-only` and removal of local prod write credentials with defense-in-depth confirmation), §4.7 (allow enabling auto-merge via `pinpoint-agent` MCP while blocking ruleset/queue bypasses), and §4.10 (drop retired `approve-ui.sh`/`gh pr update-branch`/`gh pr merge`, keep `worktree_reap.py`, `crabbox-slot`, and read-only `gh` frictionless); add §4.11 (`github-pinpoint` MCP under `pinpoint-agent` for PR writes, read-only `gh` unprompted) and §4.12 (block Vercel prod mutations and production migrations); align §7.4 to `pinpoint-gate`; amend §8.6 so the Mac Huddle leader auto-closes merged `(PP-xxxx)` Beads. |
| 2026-12-05 | Initial draft populated from PinPoint, dotfiles, Huddle, Claude Code, and Antigravity hook and process configurations, plus Claude and Beads memory audit. |
