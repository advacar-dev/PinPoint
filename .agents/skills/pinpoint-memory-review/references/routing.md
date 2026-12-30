# Routing a fact to the right tier

Load this when deciding **where a fact belongs**. The `SKILL.md` runbook covers how a review pass is run; this file is the judgment layer it defers to.

## The cost table

Every destination differs in **when you pay for it**:

| Destination                               | Token cost                   | Fires when            |
| :---------------------------------------- | :--------------------------- | :-------------------- |
| `.claude/hooks/` / `scripts/hooks/`       | zero                         | always — mechanically |
| `AGENTS.md` / `CLAUDE.md` (always-loaded) | every session                | always                |
| `.agents/skills/`                         | on matching task             | task match            |
| Claude auto-memories                      | index always, body on demand | description match     |

## The rule

**Route each fact to the cheapest tier that still guarantees it fires when needed.**

Both halves are load-bearing:

- _Cheapest_ — an always-loaded tier is paid for by every session forever, whether or not the fact is relevant. That cost is invisible and compounds.
- _Still guarantees it fires_ — a fact demoted below the tier that reaches it might as well be deleted. A non-negotiable in a skill is worse than useless: it reads as covered while firing only when someone happens to load that skill.

Two consequences fall out of the table:

**Always-loaded instructions (`AGENTS.md` / `CLAUDE.md`) are the most expensive prose tier.** Every line is paid for on every turn of every session, and Antigravity truncates any always-loaded rule file over 24,000 bytes. Reserve them strictly for universal cross-task invariants; drain scoped guidance into skills or hooks.

**Claude auto-memories are the cheap resting place for personal/session facts.** The body loads only on a description match, so an unused memory costs one index line. This is where accumulated background knowledge belongs by default, which also means a weak `description:` is a real defect: it is the only thing standing between the fact and recall.

## Rules about the destinations themselves

**Scoped guidance belongs in portable skills.** Route task- and domain-specific knowledge to `.agents/skills/`, or to mechanism (`.claude/hooks/` / `scripts/hooks/`) when it can be mechanically enforced.

**`AGENTS.md` is not a promotion destination for memory review.** It is the always-on project policy. Never promote memories into it.

## The three defects

### 1. Too expensive for its value → demote

A fact in an always-loaded tier that only matters sometimes. The tell: you can name the trigger. "Only when touching migrations", "only when writing an E2E spec", "only on the deploy path" — each of those is a portable skill, not an always-loaded `CLAUDE.md` / `AGENTS.md` line.

The strongest form of this is demotion to **mechanism**: see defect 2.

### 2. Too cheap to fire when needed → promote

A fact that got violated, or nearly did, because it sat somewhere nothing loaded. Being _recorded_ is not the same as being _reachable_.

**Ask "could this be a hook?" for every rule-shaped fact.** It is the highest-value question in the review. A hook costs zero tokens and cannot be forgotten, skimmed, or reasoned around — it is strictly better than any prose that says the same thing. If a hook can enforce it, prose about it is redundant at best.

The counter-case: **creation-type prohibitions cannot be path-scoped.** A rule like "never make a second X" has to live in always-loaded instructions (or a lint/check gate), because a path-scoped rule cannot fire on a file that does not exist yet.

### 3. Present in more than one tier → dedupe

Delete the redundant copies and keep the best-written one at the correct tier. **Merge before deleting** when the copies each carry detail the others lack — the failure mode here is not duplication, it is deleting the copy that happened to hold the useful part.

⚠️ **Search with `rg --hidden`.** Default `rg` skips dotfile directories, so `.agents/` and `.claude/` are invisible and a dedupe sweep will report false-clean.

## Worked examples

**Duplication where the copies are not equal — the tmux `-CC` fact.** It lives in three places: a Bazzite memory file, comments in `dotfiles/mac/.zshrc.local`, and the `bazzite` skill. The naive dedupe keeps the skill's copy and deletes the rest — which would destroy the `kill -WINCH <server-pid>` recovery procedure, the single most useful part, present only in the Bazzite memory. Correct handling: merge the recovery into the skill copy first, _then_ delete the others. This is why defect 3 says merge-before-delete rather than pick-one.

**Straight duplication — `copilot-quota`.** It existed across two memory stores: same fact, no distinct detail. It was also time-boxed — the quota reset at month start, and the bot reviewer it described was retired outright on 2026-08-02 — so the real verdict was neither "keep both" nor "keep one" but _expired — delete both_.

**Demotion to mechanism — `--no-verify`.** "Never use `--no-verify`" is prose in the global instructions. There is already a hook stack enforcing commit gates. If a hook can reject the flag outright, the prose is redundant and should go; if it cannot, the prose stays and the gap is worth a GitHub Issue. Either way the review's job is to _ask_, not to leave a rule sitting in prose because it has always been there.

**Targeting a portable skill — a scoped gotcha.** A fact that only matters when editing `drizzle/meta` is a textbook `pinpoint-deployment` candidate. It belongs in that skill, not in always-loaded instructions.

## The exception: facts only Tim can adjudicate

The `feedback_*` class — "delegate to subagents for Fable cost", "DRY at two when the thing is load-bearing", "he skims long replies" — cannot be verified by any agent. There is no file to check and no command to run. These are **surfaced as questions, never as proposals.**

**Only surface one when there is a signal.** Valid signals:

- another item in the corpus contradicts it
- a newer memory supersedes or narrows it
- it has gone months without any reinforcement in the transcript record

Asking about every feedback memory each week trains Tim to rubber-stamp the list, which destroys the veto gate the whole review depends on. Silence about a feedback memory is the correct default.
