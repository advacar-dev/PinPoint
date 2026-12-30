---
name: pinpoint-chores
description: >-
  Weekly PinPoint maintenance checklist. Use when Tim says "let's do chores" or
  when the SessionStart chores-nag fires.
---

# pinpoint-chores

> **Use when:** the SessionStart nag fires (`🧹 Weekly chores are N days overdue — say "let's do chores".`), Tim says "let's do chores" / "do the chores", or you want the weekly maintenance checklist. Triggers on "chores", "weekly chores", "chores nag".

The weekly **chores** session is one focused, human-in-the-loop pass over periodic maintenance — version-pin drift, compiler/linter upkeep, Dependabot & routine reviews, Sentry & Supabase advisors, Pinball Map docs drift, GHA infra-flake triage, backup/role verification, and monthly cloud spend. Keeping these here keeps `pinpoint-briefing` fast and focused on active work.

This skill is the **single source of truth** for the checklist (do not duplicate the checklist into `advacar-dev/pinpoint-ops#7`'s issue body).

## How the nag works (context)

- **State + due date + billing history** live in the **private** ops repository on standing GitHub Issue **[`advacar-dev/pinpoint-ops#7` (`Weekly Chores`)](https://github.com/advacar-dev/pinpoint-ops/issues/7)** (`advacar-dev/PinPoint` is public, so private billing baselines and ops/security notes never go there). The top of `pinpoint-ops#7`'s body carries a machine-readable HTML comment block:

  ```markdown
  <!-- chores-state:start -->

  next_due: YYYY-MM-DD
  state: dormant
  <!-- chores-state:end -->
  ```

- **The nudge** is `.claude/hooks/session-start-chores-nag.sh` (invoked directly by Claude Code `SessionStart` and wrapped by `scripts/hooks/antigravity-nudges.cjs session-start-chores` in Antigravity). It reads `advacar-dev/pinpoint-ops#7` via `gh issue view 7 --repo advacar-dev/pinpoint-ops --json body,state`, cached locally for **6 hours** at `${XDG_CACHE_HOME:-$HOME/.cache}/pinpoint/chores-nag.json`:
  - **Dormant** — `next_due` in the **future** → silent.
  - **Due** — `next_due` in the **past**, issue `OPEN`, and `state` is **not** `in_progress` → **nag** (`due today` or `N day(s) overdue`).
  - **Working** — `state: in_progress` → silent while chores are actively under way.
- **Tooling note (`pinpoint-ops` vs `PinPoint`):** `github-pinpoint` MCP is scoped to `advacar-dev/PinPoint`. Read and update `advacar-dev/pinpoint-ops#7` (and file any private security/billing/ops issues) using `gh issue view|edit|comment|create --repo advacar-dev/pinpoint-ops`.
- **Reset** = when you finish, set `next_due` to next Saturday (`YYYY-MM-DD`) and `state: dormant` on `advacar-dev/pinpoint-ops#7`, post a signed run-summary comment, and remove the local cache file so new sessions immediately see the updated state.

## Running the chores

1. **Read `advacar-dev/pinpoint-ops#7` and mark `state: in_progress`:**
   - Read the current body (`gh issue view 7 --repo advacar-dev/pinpoint-ops --json body,comments`), flip `state: dormant` → `state: in_progress` in the `<!-- chores-state:start -->` block (`gh issue edit 7 --repo advacar-dev/pinpoint-ops --body-file ...`), and clear the local nag cache:

     ```bash
     rm -f "${XDG_CACHE_HOME:-$HOME/.cache}/pinpoint/chores-nag.json"
     ```

2. **Delegate context-heavy items when helpful.** GHA infra-flake triage, Sentry / Supabase advisor sweeps, and routine-filed issue reviews can read substantial output. Dispatch a subagent with the item's runbook pointer to return findings + proposed issues, while you run quick checks (version pins, vendored-docs diff, backup/role scripts) inline.

3. **Triage, don't boil the ocean — and respect public vs private routing (`docs/agents/issue-tracker.md`):**
   - **Public product/code bugs, tasks, and CI flakes:** file in `advacar-dev/PinPoint` via `github-pinpoint` MCP (`issue_write` with `method: "create"`, `type: "Bug" | "Task" | "Feature"`, no labels, signed `—Claude` / `—Antigravity` / `—Codex`) and add to [Project #1](https://github.com/orgs/advacar-dev/projects/1).
   - **Unpatched security vulnerabilities, credential/role exposure, billing anomalies, and internal ops details:** file in private `advacar-dev/pinpoint-ops` (`gh issue create --repo advacar-dev/pinpoint-ops`) or as a private GitHub Security Advisory — **never** in public `advacar-dev/PinPoint`.

### Checklist

1. **Stale version-pin checks** (mise tools, pnpm)
   - **Ownership first.** Hosted Renovate may propose updates only for exact tool pins in root `mise.toml`, with the matching `mise.lock` changes and no automerge. Dependabot remains the sole owner of npm dependencies and GitHub Actions. The pnpm `packageManager` checksum in `package.json` remains a manual chores surface. Renovate groups minor and patch bumps of the other mise tools into one weekly `toolchain` PR (a tool still inside its release cooldown is left out of that PR and joins a later one); major bumps and the Supabase CLI each get their own PR. Review open bot proposals before doing a duplicate manual bump.
   - **Supabase CLI pin.** `mise.toml` (`[tools].supabase`) is the single executable-version authority for local development, Bazzite, CI, and preview orchestration. GitHub workflows consume it through the shared mise action; there are no workflow-local version mirrors to edit. The pin does not own Supabase service images, generated worktree configuration, container lifecycle, or production migration behavior.
     - Renovate applies a 7-day release cooldown. Before accepting a proposal, validate **Bazzite rootless-Podman / SELinux compatibility** and a local stack start — the CLI version triggered the SELinux bind-mount breakage documented in `pinpoint-deployment`, so a bump is a functional change, not a number swap.

       ```bash
       # authoritative pin, resolved lock entries, and latest upstream release:
       rg -n 'supabase' mise.toml
       rg -n 'supabase' mise.lock
       gh api /repos/supabase/cli/releases/latest --jq .tag_name
       ```

     - For a manual bump, update `mise.toml`, run `mise lock`, then confirm `pnpm run check:python` is green and the local stack starts on an SELinux host. Do not add a host installer or workflow-local version mirror.
   - **pnpm version pin.** The pnpm binary is pinned in the `packageManager` field of `package.json` with its SHA-512 integrity hash, and `mise` reads and verifies that declaration directly without Corepack. **Dependabot cannot bump this field** ([dependabot-core#4830](https://github.com/dependabot/dependabot-core/issues/4830)); Dependabot's pnpm support only updates deps _inside_ the lockfile, never the `packageManager` pin.
     - **Self-switching stays off.** `pmOnFail: ignore` in `pnpm-workspace.yaml` keeps `pnpm-lock.yaml` a single YAML document; GitHub's dependency graph reads only the first document, so the environment document any other value writes hides every npm package from Dependabot alerts. The pin governs local machines and CI only: Vercel installs from the frozen lockfile with its own bundled pnpm 12.x (Corepack is deliberately off there). A bump changes only `packageManager` and `mise.lock`; `test_pnpm_lockfile_is_single_document` fails if the lockfile regains that document.
     - **Apply a 30-day cooldown** (supply-chain soak — same rationale as the Dependabot npm cooldown): bump only to the newest stable pnpm ≥30 days old, never the just-released `latest`:

       ```bash
       npm view pnpm time --json | python3 -c "import json,sys,datetime as d; t=json.load(sys.stdin); t=t[0] if isinstance(t,list) else t; c=d.datetime.now(d.UTC)-d.timedelta(days=30); r=[(v,ts) for v,ts in t.items() if '-' not in v and v.split('.')[0].isdigit()]; r.sort(key=lambda x:list(map(int,x[0].split('.')))); print(next(v for v,ts in reversed(r) if d.datetime.fromisoformat(ts.replace('Z','+00:00'))<=c))"
       ```

     - If it's newer than the current pin (mind major bumps — read the pnpm release notes/migration guide first), update `packageManager` in `package.json` with the new version and its sha512 integrity hash (from `npm view pnpm@<version> dist.integrity` converted to `+sha512.<hex>`), run `mise lock` and `mise install --locked`, then verify no unexpected `pnpm-lock.yaml` churn (`pnpm install --frozen-lockfile`), `pnpm audit --audit-level=high` still resolves, and `pnpm run check` is green. PR it through the normal workflow; file a GitHub Issue if a major bump needs real migration work.

2. **TypeScript compiler maintenance**
   - TypeScript 7 is installed as `typescript`; its native `tsc` runs the app, test, E2E, and Next build type checks. Read `docs/plans/2026-06-27-typescript-7-upgrade-plan.md` only for the rollout record.
   - When bumping `typescript`, run `pnpm run typecheck`, `pnpm run typecheck:tests`, `pnpm run typecheck:e2e`, and `pnpm run build` (via Crabbox or CI on the 16 GB Mac).
   - When bumping `oxlint` / `oxlint-tsgolint`, run `pnpm run lint` (the sole lint engine).

3. **Dependabot & Renovate updates**
   - Review open Dependabot and Renovate PRs (`gh pr list --author "app/dependabot"` and `gh pr list --author "app/renovate"`). Adopt and drive any held or `ownerless` ones through `pinpoint-pr-workflow` and report them ready; file a GitHub Issue for any bump that needs real migration work.

4. **Changelog PR from the Weekly Review routine**
   - The consolidated Weekly Review cloud routine opens a changelog PR (`docs/changelog-<date>`) when user-facing PRs merged that week. Adopt it (removing `ownerless`), review/supplement it if needed, and report it ready via `pinpoint-pr-workflow`.

5. **Sentry + Supabase advisor checks**
   - **Sentry — new production errors.** Use the `sentry` CLI (`brew install getsentry/tools/sentry`; requires `sentry auth login` once) or Sentry MCP: run `sentry issue list --query "is:unresolved age:-7d"` (inspecting hits with `sentry issue view <ID>` or `sentry issue events <ID>`). Flag high-event-count issues and new regressions; file `Bug` GitHub Issues (in private `advacar-dev/pinpoint-ops` if an error exposes user data or an unpatched security flaw; otherwise in `advacar-dev/PinPoint` stripped of PII).
   - **Supabase advisors — prod** (`project_id` = `udhesuizjsgxfeotqybn`, PinPoint-Prod). Use the `supabase` CLI (requires `supabase login`): run `supabase db advisors --remote=udhesuizjsgxfeotqybn --type security` (RLS gaps, exposed tables/functions, auth misconfig) and `supabase db advisors --remote=udhesuizjsgxfeotqybn --type performance` (unindexed FKs, RLS initplan re-evaluation, unused indexes). ERROR-level security lints are immediate-attention. **Known-intentional:** tables with RLS **enabled but zero policies** are the deliberate Drizzle-superuser-only pattern (migration 0034), not a regression — don't file them. If the CLI isn't authenticated, note the one-line skip and move on. File unpatched security lints in private `advacar-dev/pinpoint-ops` and pure performance indexes in `advacar-dev/PinPoint`.

6. **Review `ownerless` issues filed by cloud routines**
   - Scheduled cloud routines file `ownerless`-labeled GitHub Issues across `advacar-dev/PinPoint` (flaky-test reports, Spec Conformance Audit, Renovate dependency dashboard) and private `advacar-dev/pinpoint-ops` (Weekly Security Review findings).
   - List and review everything filed since the last chores session (`gh issue list --repo advacar-dev/PinPoint --label ownerless --state open` and `gh issue list --repo advacar-dev/pinpoint-ops --label ownerless --state open`), prioritize valid items in Project #1 (removing `ownerless` when adopted/triaged with Tim's decisions), or close declined items with a signed rationale comment.

7. **PinballMap vendored-docs drift check** (CORE-PBM-001)
   - Fetch the live `https://pinballmap.com/llms.txt` and `https://pinballmap.com/robots.txt`, and diff each against the vendored copy in `docs/external/` (`pinballmap-llms.txt`, `pinballmap-robots.txt`). These must stay **byte-identical** to what Pinball Map serves.
   - If either changed: refresh the vendored file verbatim from source, then re-review the conduct / rate-limit / attribution implications against `src/lib/pinballmap/`. File a GitHub Issue if the change affects API conduct (not just a trivial wording tweak).

8. **GHA infra-flake triage (`advacar-dev/PinPoint#2821`)**
   - Run the weekly triage procedure in `docs/runbooks/gha-flake-log.md` against standing public **GitHub Issue [`advacar-dev/PinPoint#2821` (`GHA Infra-Flake Log`)](https://github.com/advacar-dev/PinPoint/issues/2821)**: read new sighting comments past the `**Triaged through:**` cursor (plus any recent unlogged GHA infra failures), cluster by signature, rule out non-issues as `accepted-noise`, catch regressions against `fixed` rows, open normal `Bug` GitHub Issues for genuine recurring infra problems, and rewrite `#2821`'s body ledger with the updated cursor via `github-pinpoint` MCP (rotating to a fresh issue if comments exceed ~100).

9. **Prod backup + read-only-role validation**
   - **Backups.** Run `pnpm run chores:backups`. It calls `supabase backups list` against PinPoint-Prod and asserts the daily physical backups are still happening: newest COMPLETED backup < 48h old, at least 7 retained, `walg_enabled` true. It warns on a 24–48h-old newest backup, any non-`COMPLETED` entry, and a >36h gap inside the window; it reports `pitr_enabled` so a posture change is visible.
     - **What this proves and doesn't.** It attests that backups **exist** and are being **retained**; it does **not** prove they restore.
     - On **FAIL**: check the Supabase dashboard and `status.supabase.com` before assuming the script is wrong, then file a **`P1` issue in private `advacar-dev/pinpoint-ops`**.
     - On **WARN**: note it in the chores summary comment on `advacar-dev/pinpoint-ops#7`; a single skipped day isn't an incident, a pattern across weeks is.
     - Requires `supabase login`.
   - **Read-only role drift.** Run `pnpm run chores:readonly-role`. `pinpoint_readonly` auto-inherits SELECT on every new `public` table, which means a migration adding a token/secret/hash column silently re-exposes it. This runs `scripts/sql/verify-readonly-role.sql` against prod's `pinpoint_readonly` connection (needs `POSTGRES_URL_READONLY` set to prod's value; see `docs/ENV_VARS.md`).
     - **Pass:** `PASS — pinpoint_readonly's privileges still match scripts/sql/readonly-role.sql.`
     - **Real drift:** `FAIL — pinpoint_readonly has drifted from what readonly-role.sql intends`, with psql's warnings naming which check(s) tripped. File an issue in **private `advacar-dev/pinpoint-ops`** (**`P1`** if a credential-shaped column is readable, **`P2`** for other drift), revoke the specific column grant (`REVOKE SELECT (<column>) ON public.<table> FROM pinpoint_readonly;` via admin connection), and re-run.
     - **Incomplete verification:** `FAIL — could not complete the verification` (expired credential, network blip, timeout). Not a finding — fix the connection issue and re-run.

10. **Monthly cost review** (Vercel + Supabase — recorded ONLY in private `advacar-dev/pinpoint-ops#7`)
    - **Cadence.** Run this item in the first chores session of each calendar month; skip it when `advacar-dev/pinpoint-ops#7` already has a `Cost review YYYY-MM` comment for the current month (`gh issue view 7 --repo advacar-dev/pinpoint-ops --json comments`).
    - **Baseline.** Compare against the previous month's `Cost review` comment on `advacar-dev/pinpoint-ops#7`.
    - **Vercel** (team Advacar, `team_zzA06X2OovTRICJvumy6ECff`). Query billing through the `vercel` CLI to summarize the current and previous billing periods by service:

      ```bash
      vercel api "/v1/billing/charges?teamId=team_zzA06X2OovTRICJvumy6ECff&from=<2 months ago>T00:00:00.000Z&to=<tomorrow>T00:00:00.000Z" \
        | jq -s 'group_by(.BillingPeriodStart) | map({period: .[0].BillingPeriodStart[0:10], billed: (map(.BilledCost)|add), list: (map(.ListCost)|add), by_service: (group_by(.ServiceName) | map({s: .[0].ServiceName, qty: (map(.ConsumedQuantity // 0)|add), unit: .[0].ConsumedUnit, list: (map(.ListCost)|add), billed: (map(.BilledCost)|add)}) | sort_by(-.list))})'
      ```

      `ListCost` is usage at list price; `BilledCost` is what is charged after the Pro plan's $20 monthly usage credit. Flag any usage service with `BilledCost` above $0.01, total list-price usage near $20, or a service whose quantity at least doubled month over month. For a jump, rerun with one service grouped by `.ChargePeriodStart[0:10]` to find the day it started, then match that day against `git log origin/main`.

    - **Supabase** (org Advacar, `uqvbwvfufqrwyapomspx`; project PinPoint-Prod). Read the month's invoice from Gmail (`from:invoice+statements@supabase.com`, charged around the 9th), then open `https://supabase.com/dashboard/org/uqvbwvfufqrwyapomspx/usage` in the browser and flag any metric near or over the Pro plan quota or any compute add-on line on the invoice.
    - **Pricing notices.** Search Gmail (`from:(vercel.com OR supabase.com) newer_than:35d (pricing OR billing OR "starts")`) and note each change with its start date and estimated effect on PinPoint's bill.
    - **Record.** Post a signed comment `Cost review YYYY-MM: Vercel $<last invoice> (<list-price usage>/$20 credit), Supabase $<last invoice>; <changes and anomalies>` on **private `advacar-dev/pinpoint-ops#7`** (`gh issue comment 7 --repo advacar-dev/pinpoint-ops --body ...`), and file private `advacar-dev/pinpoint-ops` issues for billing/ops anomalies.

## Finish: re-arm the nag on `advacar-dev/pinpoint-ops#7`

When chores are done:

1. **Append a run summary comment** to `advacar-dev/pinpoint-ops#7` (`gh issue comment 7 --repo advacar-dev/pinpoint-ops --body ...`):

   ```text
   Chores done YYYY-MM-DD: <concise summary of what was reviewed and any issues filed>.

   —<Claude|Antigravity|Codex>
   ```

2. **Re-arm the `chores-state` block** at the top of `advacar-dev/pinpoint-ops#7` (`gh issue edit 7 --repo advacar-dev/pinpoint-ops --body-file ...`), setting `next_due` to **next Saturday** (`YYYY-MM-DD`) and `state: dormant`:

   ```markdown
   <!-- chores-state:start -->

   next_due: 2027-01-02
   state: dormant
   <!-- chores-state:end -->
   ```

   Do **not** close `advacar-dev/pinpoint-ops#7` — it is a permanent recurring state holder.

3. **Clear the local nag cache** so new local sessions immediately pick up the dormant state:

   ```bash
   rm -f "${XDG_CACHE_HOME:-$HOME/.cache}/pinpoint/chores-nag.json"
   ```

> **UTC midnight boundary:** `next_due: YYYY-MM-DD` is parsed as **UTC midnight** (`00:00:00Z`) of that date. In US-Central that ticks over Friday evening local time — normal and expected for a weekly cadence.
