# PinPoint Development Instructions (Claude Code)

@AGENTS.md

**In a contributor's fork**, `CONTRIBUTING.md` replaces "Issue tracker" and "Code review" below.

## Agent skills

### Issue tracker

PinPoint tracks durable project work in GitHub Issues + [Project #1](https://github.com/orgs/advacar-dev/projects/1). See `docs/agents/issue-tracker.md`.

### Domain docs

PinPoint uses single-context domain documentation. See `docs/agents/domain.md`.

## Claude Code-Specific

### Code review

`REVIEW.md` at the repo root is the canonical review rubric. Read it before launching the code-review skill.

The required review is the automated `Claude Review` CI check; a local `/code-review`
is optional. The flow is canonical in `AGENTS.md` §5 "Getting a PR reviewed".
