# PinPoint Test-Pruning Campaign

Campaigns are run by Tim's own agents. In a contributor's fork, do a focused audit from [SKILL.md](SKILL.md) instead.

A campaign prunes one subsystem's whole test surface, such as a feature area (machines, issues, notifications) or a test layer (the E2E suite, PGlite integration). Everything in [SKILL.md](SKILL.md) applies to every lane: the retention bar, candidate evidence, edit shape, and validation.

A campaign is tracked as a **parent GitHub Issue** (`Task`) with **one sub-issue per lane** (`docs/agents/issue-tracker.md` — each lane lands as its own independent PR, which is an earned multi-PR sub-issue slice). A baseline pass runs first. Each lane sub-issue then lands as its own PR so every review covers one production owner. The GitHub Issues are the durable record (`gh issue`), and each session reads its lane issue before starting:

| Issue           | Body holds                              | Comments hold                                |
| --------------- | --------------------------------------- | -------------------------------------------- |
| Parent campaign | Baseline results and the lane→file map  | Links to lane PRs; campaign metrics at close |
| Lane sub-issue  | That lane's ledger, then its layer plan | Branch, PR, mutation results, follow-ups     |
| Defect (`Bug`)  | The failing test and the isolated cause | PR and pre-/post-fix results                 |

Draft working plans in the session scratchpad and keep the authoritative ledger/plan updated in the issue body via `gh issue edit`, posting milestone breadcrumbs via `gh issue comment`.

Each phase ends on a completion criterion; finish it before starting the next.

## Baseline pass

### 1. Baseline

Record the subsystem's production and test line counts, and run every in-scope suite at the starting `main` SHA. Each baseline failure is evidence of a product bug or an unmigrated contract (CORE-TEST-010). File a `Bug` sub-issue for each one under the parent campaign issue (`docs/agents/issue-tracker.md`).

**Done when:** every in-scope test file has a recorded pass/fail result and line count in the campaign issue body, and every failure has a `Bug` issue.

### 2. Lanes

Split the surface into lanes by production owner, not by test directory. Typical PinPoint lanes:

- **Issues and comments:** lifecycle, status transitions, comment edit/delete, timeline and audit trail;
- **Machines and roster:** machine CRUD, ownership and loaners, tags and collections, quick search;
- **Auth and permissions:** the permission matrix, route protection in the proxy, sessions, user management;
- **Notifications:** email via Mailpit, Discord dispatch, notification formatting;
- **Integrations:** Pinball Map sync, OPDB, iScored, Vercel Blob storage;
- **Journeys:** multi-page E2E flows (bug class F).

**Done when:** every in-scope test file and E2E spec belongs to exactly one lane in the campaign issue body, and each lane has its own sub-issue under the campaign issue.

## Lane sub-issue

Each lane is one worktree, one branch, and one PR. Lanes are independent, so separate sessions can run them in parallel. If a layer plan would make a PR too large to review in one sitting, split the lane into separate sub-issues, one PR each. Land the keeper additions before the deletions that depend on them.

### 3. Ledger

Read every test declaration and table case in the lane against its production owner, callers, and history. Mark each one in the ledger:

- **`R` Retain:** name the contract and its bug class (A–J in `pinpoint-testing`), and cite the `CORE-TEST-*` rule it enforces when one applies. A test moving to a canonical file stays `R`, with the target file noted.
- **`F` Fix:** keep the contract, repair the assertion (an assertion-free render, a presence-only check that should drive the handler).
- **`C` Consolidate:** name the keeper that absorbs it, such as an `it.each` row in `src/lib/supabase/middleware.test.ts` or `src/test/integration/issue-detail-permissions.test.ts`.
- **`D` Delete:** name the stronger owner that remains, or why no contract exists.

**Done when:** every declaration in the lane has a mark and a written rationale in the lane sub-issue body.

### 4. Layer plan

Read the ledger as a whole to find redundant layers, not just redundant tests:

- **Mocked DB unit tests vs. PGlite integration:** retire unit tests built on canned Drizzle mocks (CORE-TEST-004) in favor of PGlite integration tests of the same service.
- **E2E vs. integration:** when a spec exercises a single Server Action or permission check with no page transition, move that contract to an integration test and reduce the spec. Keep Playwright coverage for behavior an async Server Component owns (CORE-TEST-002); integration tests cannot render one.
- **Test-only seams:** list the exports, parameters, and bypasses that lose their last caller once the plan lands (CORE-TEST-008).

**Done when:** the lane sub-issue body names the retired files, the keeper for each contract, the assertions merging into keepers, and the production seams to delete.

### 5. Cutover

1. Move or consolidate assertions into the keepers.
2. Run each keeper at its layer (commands in SKILL.md, Validation step 1).
3. Delete retired test files and their dead helpers.
4. Delete the production seams the plan listed. The E2E harness is out of scope (CORE-TEST-008).
5. `pnpm run check`, then commit.

**Done when:** the plan is applied, its seams are deleted, and all keepers pass.

### 6. Preservation proof

1. An independent reviewer (a subagent or fresh session handed the diff and the ledger, not your conclusions) checks whether any contract lost its only test.
2. With the cutover committed, run the mutation check from SKILL.md Validation step 2 for every consolidated or deleted contract: mutate the owner's behavior, watch the keeper go red, restore, watch it go green.

**Done when:** every consolidated contract has a recorded red result against a behavior mutation in a comment on the lane sub-issue, and the production files match `HEAD`.

### 7. Land

Merge `origin/main`. When `main` added tests to a file this lane deleted, port those contracts into the keeper. Run `pnpm run check` and the keepers again, then land per SKILL.md. Add the lane's line diff (production and test), `Fixes #<lane-issue>`, and mutation results to the PR body.

**Done when:** the PR is open per `AGENTS.md` §5, CI and Claude Review pass with every conversation resolved, and the lane sub-issue references the PR.

## Defect issue

For each baseline failure, and each defect a lane exposes: isolate the product bug and fix it in the production owner in its own PR (`Fixes #<defect-issue>`). Record the test failing before the fix and passing after (CORE-TEST-007). A lane whose keeper depends on the fix is marked blocked by the defect issue via `gh issue` (`--blocked-by`).

**Done when:** the fix PR is open with the pre-fix failure and post-fix pass recorded.

## Closing the campaign

When every lane and defect PR has merged (auto-closing its sub-issue), record the campaign metrics in a signed comment on the parent campaign issue: baseline versus final lines (production and test), retired layers, keepers, and mutation results. Then close the parent campaign issue via `gh issue close`.
