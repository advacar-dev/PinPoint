# Briefing Output Format

```
╔══════════════════════════════════════════════════════╗
║              PINPOINT SESSION BRIEFING               ║
╚══════════════════════════════════════════════════════╝

📅 Date: [today]

## 🚨 Needs Immediate Attention
[Anything failing on main / Deploy Gate / Nightly, critical security alerts, P0/P1 bugs, or unowned security issues]

## 🔐 Security
pnpm audit:    [X vulns (critical/high/moderate)] or ✅ clean
Dependabot:    [X open alerts] — link to any mergeable PRs

## 📋 Open PRs
[Table from `gh pr list`: PR# | Title | CI | Review | Gate | Merge]
Highlight: any with `ownerless` label, failing CI, or stale > 7 days

## 🏗️ Main Branch Health
[Newest executed Deploy Gate & Nightly runs on main: pass/fail — flag with link when any tip run did not pass]

## 📦 Project #1 & GitHub Issues
In progress:   [items with Project #1 Status = `In Progress`]
Ready (top):   [top 5 `Ready` items ordered by Priority `P0` → `P3`]
P0 / P1 open:  [any `P0` or `P1` issues not yet `In Progress` or `In Review`]
Ownerless:     [`ownerless` issues opened by scheduled routines/bots awaiting adoption — or ✅ none]
New (5 days):  [#NNN Title (created YYYY-MM-DD)]

## 🌿 Worktree Health
[From worktree_reap.py: reapable, review, and active worktrees; orphan stacks and slots; anything UNKNOWN]

## 🚀 Recommended Next Actions
1. [Highest impact / most urgent item]
2. [Second priority]
3. [Third priority]
```
