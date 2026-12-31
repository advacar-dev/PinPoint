#!/usr/bin/env python3
"""
worktree_reap.py — reclaim finished worktrees and what deleted ones left behind.

Dry-run by default; `--apply` acts. Two sections:

**Finished worktrees** still on disk, removed through `worktree_cleanup.py`.
"No open PR + clean tree" also describes an agent that has not opened its PR
yet, so a worktree is reaped only on positive proof that nothing can be lost:

- REAP/merged — its newest PR merged, `HEAD` is *exactly* that PR's
  `headRefOid`, and the tree is clean. Branches are squash-merged, so their
  commits never become ancestors of `main`: only SHA equality proves it.
- REAP/empty — clean, zero commits ahead of `origin/main`, at least a day old.
  Nothing unique is on it, so no PR state could change that and `gh` is not
  asked. The age floor keeps an agent's brand-new worktree safe.
- REVIEW — commits without a merged PR, commits after the merge, a dirty tree
  (untracked files and prototype work count, gitignored files don't), or a PR
  state `gh` could not report. Never touched.
- KEEP — an open PR, a young empty worktree, a live process (this one too)
  whose cwd is inside it, or another worktree inside it.

**Orphan stacks**: Supabase stacks whose worktree directory is gone and that Git
no longer protects (a locked worktree may sit on an unmounted drive). `supabase
stack list` covers every project on the machine, so only stacks named `pinpoint`
or located under this repository's main checkout count. Crabbox's runner stacks
use the CLI's classic mode and never appear in that list.

**Unknown is never zero.** A failed `gh` query or `supabase stack list` makes
that part UNKNOWN: it is printed and nothing is removed on its strength. A dry
run exits 0 so callers (such as briefings) still render its report; `--apply`
exits 1 when a removal failed or anything it would have acted on was UNKNOWN.

`--branch` limits the run to one worktree and skips orphans: the post-merge step
(`python3 scripts/worktree_reap.py --apply --branch <branch>`) the agent runs
after its PR merges.
`--orphans-only` limits the run to orphan stacks — never inspecting or deleting
any live worktree still on disk (mutually exclusive with `--branch`).
`--quiet` prints one summary line. A dry run gives all
its gh and Supabase CLI calls a shared time budget, so a slow answer reads as
UNKNOWN instead of stalling the briefing; `--apply` has none, so a removal is
never cut off halfway.
"""

import argparse
import json
import os
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from supabase_stack import (  # noqa: E402
    STACK_NAME,
    Stack,
    StackError,
    destroy_stack,
    list_stacks,
)
from worktree_setup import is_main_worktree, nested_worktrees  # noqa: E402

CLEANUP_SCRIPT = Path(__file__).resolve().parent / "worktree_cleanup.py"
PROTOTYPE_MARKER = ".prototype-mode"
PROTOTYPE_ROOT = Path("src/app/(dev)/prototype")
PROTOTYPE_PERMANENT_FILES = frozenset({"layout.tsx"})

EXIT_OK = 0
EXIT_FAILED = 1
TIER_REAP, TIER_REVIEW, TIER_KEEP = "REAP", "REVIEW", "KEEP"

#: An empty worktree younger than this may be an agent that has not committed.
EMPTY_MIN_AGE_HOURS = 24
GH_CONCURRENCY = 12
#: In a dry run every gh and Supabase CLI call shares this budget.
REPORT_BUDGET_SECONDS = 20.0

#: Where macOS and Linux mount removable drives.
MOUNT_PARENTS = frozenset({"/Volumes", "/mnt", "/media", "/run", "/run/media"})


def _time_left(deadline: float | None) -> float | None:
    return None if deadline is None else max(0.1, deadline - time.monotonic())


# --- Finished worktrees ------------------------------------------------------


@dataclass(frozen=True)
class PrLookup:
    """PRs whose head is one branch. With `unknown_reason` set, `prs` is empty
    only because `gh` could not be asked — never read that as "no PR"."""

    prs: tuple[dict[str, object], ...] = ()
    unknown_reason: str | None = None

    def pick(self) -> dict[str, object] | None:
        """An OPEN PR wins over an older merged one; otherwise the newest."""
        pool = [pr for pr in self.prs if pr.get("state") == "OPEN"] or self.prs
        return max(pool, key=lambda pr: int(pr.get("number") or 0), default=None)


@dataclass(frozen=True)
class GitState:
    """What the worktree's own git says. `None` anywhere means unknown."""

    head: str | None = None
    dirty: bool | None = None
    ahead: int | None = None
    age_hours: float | None = None

    @property
    def settled_empty(self) -> bool:
        return (
            self.dirty is False
            and self.head is not None
            and self.ahead == 0
            and (self.age_hours or 0) >= EMPTY_MIN_AGE_HOURS
        )


@dataclass(frozen=True)
class Verdict:
    path: str
    branch: str
    tier: str
    reason: str  # doubles as the REAP sub-tier: "merged" / "empty"


def query_branch_prs(branch: str, repo_dir: Path, deadline: float | None) -> PrLookup:
    """Every PR whose head is `branch`. `--head`, not a ref lookup: merged
    branches are auto-deleted. `cwd=repo_dir` is load-bearing: `gh` picks the
    repository from its own cwd, and another repo's same-named merged branch
    would read as proof."""
    if not branch:
        return PrLookup()  # detached: no ref a PR could point at
    command = f"`gh pr list --head {branch}`"
    try:
        result = subprocess.run(
            ["gh", "pr", "list", "--head", branch, "--state", "all", "--limit", "20"]
            + ["--json", "number,state,headRefOid,headRefName"],
            capture_output=True,
            text=True,
            cwd=repo_dir,
            timeout=_time_left(deadline),
        )
        if result.returncode != 0:
            detail = (result.stderr or result.stdout).strip() or result.returncode
            return PrLookup(unknown_reason=f"{command} failed: {detail}")
        parsed = json.loads(result.stdout or "[]")
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError) as exc:
        return PrLookup(unknown_reason=f"{command} failed: {exc}")
    if not isinstance(parsed, list):
        return PrLookup(unknown_reason=f"{command} did not return a list")
    return PrLookup(prs=tuple(pr for pr in parsed if isinstance(pr, dict)))


def read_git_state(worktree: Path) -> GitState:
    """`status` honours `.gitignore`, so generated `.env.local`/`config.toml`
    are not dirt; untracked files are. `origin/main` is read without a fetch:
    stale, it only makes a branch look further ahead, which withholds a reap."""

    def git(*args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["git", "-C", str(worktree), *args], capture_output=True, text=True
        )

    try:
        status = git("status", "--porcelain=v2", "--branch")
        count = git("rev-list", "--count", "origin/main..HEAD")
    except OSError:
        return GitState()
    head, dirty = None, _prototype_state(worktree)
    if status.returncode != 0 or dirty is None:
        return GitState()
    for line in status.stdout.splitlines():
        if line.startswith("# branch.oid "):
            oid = line.removeprefix("# branch.oid ").strip()
            head = None if oid == "(initial)" else oid
        elif not line.startswith("# "):
            dirty = True
    ahead = int(count.stdout) if count.returncode == 0 else None
    return GitState(head, dirty, ahead, worktree_age_hours(worktree))


def worktree_age_hours(worktree: Path) -> float | None:
    """Hours since `git worktree add` wrote the worktree's `.git` file."""
    try:
        return (time.time() - (worktree / ".git").stat().st_mtime) / 3600
    except OSError:
        return None


def _prototype_state(worktree: Path) -> bool | None:
    """Whether ignored prototype work exists, or `None` when it cannot be read."""
    if os.path.lexists(worktree / PROTOTYPE_MARKER):
        return True
    root = worktree / PROTOTYPE_ROOT
    if not os.path.lexists(root):
        return False
    if not root.is_dir():
        return True
    try:
        return any(c.name not in PROTOTYPE_PERMANENT_FILES for c in root.iterdir())
    except OSError:
        return None


def live_process_cwds() -> tuple[set[str], str | None]:
    """Running processes' cwds, or why they can't be listed. Defence in depth:
    no REAP verdict depends on it, so a failed scan is a note, not a refusal."""
    proc = Path("/proc")
    if proc.is_dir():
        cwds: set[str] = set()
        for entry in proc.iterdir():
            if entry.name.isdigit():
                try:
                    cwds.add(os.readlink(entry / "cwd"))
                except OSError:
                    continue  # another user's process, or one that just exited
        return cwds, None
    try:
        result = subprocess.run(
            ["lsof", "-w", "-d", "cwd", "-F", "n"], capture_output=True, text=True
        )
    except OSError as exc:
        return set(), f"no /proc and `lsof` unavailable ({exc})"
    # lsof exits 1 when some files could not be listed; its stdout is still good.
    if result.returncode != 0 and not result.stdout:
        return set(), f"no /proc and `lsof` failed ({result.stderr.strip()})"
    return {ln[1:] for ln in result.stdout.splitlines() if ln.startswith("n/")}, None


def _contains(parent: Path, child: Path) -> bool:
    return parent == child or parent in child.parents


def classify(
    path: str,
    branch: str,
    lookup: PrLookup,
    git: GitState,
    live_cwds: set[str],
    self_cwd: Path,
    nested: list[str],
) -> Verdict:
    """Decide one worktree's tier. Pure — every input is already gathered."""

    def verdict(tier: str, reason: str) -> Verdict:
        return Verdict(path, branch, tier, reason)

    resolved = Path(path).resolve()
    if _contains(resolved, self_cwd):
        return verdict(TIER_KEEP, "invoking process's cwd is inside it")
    occupied = sorted(c for c in live_cwds if _contains(resolved, Path(c)))
    if occupied:
        return verdict(TIER_KEEP, f"live process cwd: {occupied[0]}")
    if nested:
        return verdict(TIER_KEEP, f"contains another worktree: {nested[0]}")
    if git.settled_empty:
        return verdict(TIER_REAP, "empty")
    if lookup.unknown_reason:
        return verdict(TIER_REVIEW, f"PR state UNKNOWN — {lookup.unknown_reason}")
    pr = lookup.pick() or {}
    state, number, merged_sha = pr.get("state"), pr.get("number"), pr.get("headRefOid")
    if state == "OPEN":
        return verdict(TIER_KEEP, f"open PR #{number}")
    if git.dirty is None or git.head is None:
        return verdict(TIER_REVIEW, "git state could not be read")
    if git.dirty:
        return verdict(TIER_REVIEW, "working tree is dirty")
    if state == "MERGED":
        if merged_sha and git.head == merged_sha:
            return verdict(TIER_REAP, "merged")
        return verdict(
            TIER_REVIEW,
            f"HEAD {git.head[:12]} is not PR #{number}'s merged "
            f"{str(merged_sha or '(unreported)')[:12]} — commits after the merge",
        )
    # A closed-unmerged PR is no evidence that anything landed, same as none.
    if git.ahead is None:
        return verdict(TIER_REVIEW, "commits ahead of origin/main unknown")
    if git.ahead:
        return verdict(
            TIER_REVIEW, f"{git.ahead} commit(s) ahead of origin/main with no merged PR"
        )
    if git.age_hours is None:
        return verdict(TIER_REVIEW, "worktree age unknown")
    return verdict(
        TIER_KEEP,
        f"no commits yet, created {git.age_hours:.0f}h ago "
        f"(empty worktrees are reaped after {EMPTY_MIN_AGE_HOURS}h)",
    )


def classify_worktrees(
    candidates: dict[str, str],
    worktrees: dict[str, str],
    repo_dir: Path,
    deadline: float | None,
    quiet: bool,
) -> tuple[list[Verdict], list[str]]:
    """Verdicts, plus the branches whose PR state is UNKNOWN. Local git first,
    so `gh` is asked (in parallel) only about worktrees it could still decide."""
    if not candidates:
        return [], []
    git_states = {path: read_git_state(Path(path)) for path in candidates}
    branches = sorted(
        {b for p, b in candidates.items() if b and not git_states[p].settled_empty}
    )
    lookups: dict[str, PrLookup] = {}
    if branches:
        with ThreadPoolExecutor(min(GH_CONCURRENCY, len(branches))) as pool:
            found = pool.map(
                lambda b: query_branch_prs(b, repo_dir, deadline), branches
            )
            lookups = dict(zip(branches, found))
    live_cwds, scan_problem = live_process_cwds()
    if scan_problem and not quiet:
        print(f"Note: live-process cwd guard off ({scan_problem}).", file=sys.stderr)
    self_cwd = Path.cwd().resolve()
    verdicts = [
        classify(
            p,
            b,
            lookups.get(b, PrLookup()),
            git_states[p],
            live_cwds,
            self_cwd,
            nested_worktrees(Path(p), worktrees),
        )
        for p, b in sorted(candidates.items())
    ]
    return verdicts, [b for b, lookup in lookups.items() if lookup.unknown_reason]


def run_cleanup(path: str, quiet: bool) -> bool:
    """Delegate removal to worktree_cleanup.py; True when it succeeded. Its
    stderr is relayed on failure even under --quiet: it says what leaked."""
    try:
        result = subprocess.run(
            [sys.executable, str(CLEANUP_SCRIPT), path], capture_output=True, text=True
        )
    except OSError as exc:
        print(f"  {path}: could not run worktree_cleanup.py: {exc}", file=sys.stderr)
        return False
    if result.stderr and (not quiet or result.returncode != 0):
        for line in result.stderr.splitlines():
            print(f"    | {line}", file=sys.stderr)
    if result.returncode != 0:
        print(
            f"  {path}: worktree_cleanup.py FAILED (exit {result.returncode}) — "
            "see its output above; the worktree may not be fully cleaned up",
            file=sys.stderr,
        )
        return False
    print(f"REAPED: {path}")  # stdout: the post-merge step's record of the reap
    return True


# --- Orphans -----------------------------------------------------------------


def orphan_stacks(
    stacks: list[Stack], protected_paths: set[str], main_path: str
) -> list[Stack]:
    """PinPoint stacks whose checkout is gone from disk. `protected_paths` are
    the worktrees Git still vouches for, such as a locked one on an unmounted
    drive; theirs are kept. So is any other checkout's, such as a separate clone,
    while the drive it is on is not mounted."""
    protected = {os.path.realpath(p) for p in protected_paths}
    return sorted(
        (
            s
            for s in stacks
            if (s.name == STACK_NAME or _is_within(s.root, main_path))
            and not Path(s.root).exists()
            and not _on_unmounted_drive(Path(s.root))
            and os.path.realpath(s.root) not in protected
        ),
        key=lambda s: s.root,
    )


def _on_unmounted_drive(path: Path) -> bool:
    """Whether a missing path stops existing right where drives are mounted."""
    nearest = next(p for p in path.parents if p.exists())
    return str(nearest) in MOUNT_PARENTS


def _is_within(child: str, parent: str) -> bool:
    child, parent = os.path.realpath(child), os.path.realpath(parent)
    return child == parent or child.startswith(parent.rstrip("/") + "/")


def list_worktree_inventory(repo_dir: Path) -> tuple[dict[str, str], set[str]]:
    """Return `({path: branch}, prunable_paths)` from `git worktree list --porcelain`.

    Git marks a missing worktree `prunable` only when it is not locked (e.g., a
    temporarily unmounted volume kept via `git worktree lock` carries `locked`,
    not `prunable`). Only `prunable` entries whose directory is gone from disk
    stop protecting their Supabase stack.
    """
    result = subprocess.run(
        ["git", "-C", str(repo_dir), "worktree", "list", "--porcelain"],
        capture_output=True,
        text=True,
        check=True,
    )
    worktrees: dict[str, str] = {}
    prunable: set[str] = set()
    current = ""
    for line in result.stdout.splitlines():
        if line.startswith("worktree "):
            current = line[len("worktree ") :]
            worktrees[current] = ""
        elif line.startswith("branch refs/heads/") and current:
            worktrees[current] = line[len("branch refs/heads/") :]
        elif (line == "prunable" or line.startswith("prunable ")) and current:
            prunable.add(current)
    return worktrees, prunable


# --- Command -----------------------------------------------------------------


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument(
        "--apply", action="store_true", help="Reclaim (default: report)."
    )
    parser.add_argument(
        "--quiet",
        action="store_true",
        help="One summary line when something is reclaimable or UNKNOWN, plus failures.",
    )
    scope = parser.add_mutually_exclusive_group()
    scope.add_argument("--branch", help="Only this branch's worktree; no orphans.")
    scope.add_argument(
        "--orphans-only",
        action="store_true",
        help=(
            "Only stacks of deleted worktrees; never inspect or remove live worktrees."
        ),
    )
    parser.add_argument(
        "--repo-dir",
        type=Path,
        help="Repository to inventory (default: $CLAUDE_PROJECT_DIR or PWD).",
    )
    return parser


def main() -> int:
    args = build_parser().parse_args()
    repo_dir = args.repo_dir or Path(
        os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd()
    )
    quiet, apply, orphans_only = args.quiet, args.apply, args.orphans_only
    deadline = None if apply else time.monotonic() + REPORT_BUDGET_SECONDS

    def log(message: str) -> None:
        if not quiet:
            print(message, file=sys.stderr)

    try:
        worktrees, prunable = list_worktree_inventory(repo_dir)
    except (OSError, subprocess.CalledProcessError) as exc:
        # Without the inventory every stack would look orphaned. Stop.
        detail = str(getattr(exc, "stderr", "") or exc).strip()
        print(f"worktree-reap: `git worktree list` failed: {detail}", file=sys.stderr)
        return EXIT_FAILED

    # Finished worktrees. The main worktree is never a candidate; `--orphans-only`
    # skips live-worktree classification and removal altogether.
    verdicts: list[Verdict] = []
    unknown_prs: list[str] = []
    reapable: list[Verdict] = []
    if not orphans_only:
        candidates = {
            path: branch
            for path, branch in worktrees.items()
            if not is_main_worktree(path) and args.branch in (None, branch)
        }
        verdicts, unknown_prs = classify_worktrees(
            candidates, worktrees, repo_dir, deadline, quiet
        )
        reapable = [v for v in verdicts if v.tier == TIER_REAP]
        merged = sum(v.reason == "merged" for v in reapable)
        log("Finished worktrees")
        if unknown_prs:
            log(
                f"PR state UNKNOWN for {len(unknown_prs)} branch(es) "
                f"({', '.join(unknown_prs)}) — reported as REVIEW, never reaped."
            )
        for title, tier in (
            (f"REAP ({merged} merged, {len(reapable) - merged} empty)", TIER_REAP),
            (
                "REVIEW — unmerged commits, a dirty tree, or UNKNOWN PR state",
                TIER_REVIEW,
            ),
            ("KEEP — open PR, young, in use, or holding a worktree", TIER_KEEP),
        ):
            group = [v for v in verdicts if v.tier == tier]
            log(f"{title}: {len(group)}")
            for v in group:
                log(f"  - {v.branch or '(detached)'} [{v.reason}]\n      {v.path}")

    # Orphan stacks; --branch (the post-merge step) is about one worktree only.
    orphans: list[Stack] = []
    stacks_unknown = False
    if args.branch is None:
        # A prunable entry whose directory is gone no longer claims a stack.
        # Locked or temporarily unmounted worktrees are not marked prunable.
        protected = {p for p in worktrees if p not in prunable or Path(p).exists()}
        log("Orphan Supabase stacks" if orphans_only else "\nOrphan Supabase stacks")
        try:
            stacks = list_stacks(timeout=_time_left(deadline))
        except StackError as exc:
            stacks_unknown = True
            log(f"UNKNOWN, not zero — {exc}. Nothing is counted or removed.")
        else:
            orphans = orphan_stacks(stacks, protected, next(iter(worktrees)))
            log(f"{len(orphans)} orphan(s)")
            for stack in orphans:
                log(f"  - {stack.id[:12]} {stack.root}")

    # Act: finished worktrees (never under --orphans-only), then orphan stacks.
    reap_failed = stack_failed = 0
    if apply:
        if not orphans_only:
            reap_failed = sum(not run_cleanup(v.path, quiet) for v in reapable)
        for stack in orphans:
            try:
                destroy_stack(stack)
            except StackError as exc:
                stack_failed += 1
                print(f"  FAILED removing {stack.id[:12]}: {exc}", file=sys.stderr)

    # Summarise.
    unknown = ["Supabase stacks"] if stacks_unknown else []
    if unknown_prs:
        unknown.insert(0, f"PR state of {len(unknown_prs)} branch(es)")
    counts = f"{len(orphans)} orphan stack(s)"
    if not orphans_only:
        counts = f"{len(reapable)} finished worktree(s) and {counts}"
    if apply:
        removed = (
            f"removed {len(orphans) - stack_failed} of {len(orphans)} orphan stack(s)."
        )
        if not orphans_only:
            done = len(reapable) - reap_failed
            removed = f"reaped {done} of {len(reapable)} worktree(s), {removed}"
        log(f"\n{removed.capitalize()}")
    else:
        flag = "--orphans-only --apply" if orphans_only else "--apply"
        log(f"\nDry-run; re-run with {flag} to reclaim {counts}.")
    reclaimable = not apply and bool(reapable or orphans)
    if quiet and (unknown or reclaimable):
        parts = [f"{counts} reclaimable (dry-run)"] if reclaimable else []
        parts += [f"UNKNOWN, not zero: {', '.join(unknown)}"] if unknown else []
        cmd_hint = (
            "`python3 scripts/worktree_reap.py --orphans-only`"
            if orphans_only
            else "`python3 scripts/worktree_reap.py`"
        )
        apply_hint = "`--orphans-only --apply`" if orphans_only else "`--apply`"
        print(
            f"worktree-reap: {'; '.join(parts)}. Run {cmd_hint}"
            f" for the report, {apply_hint} to reclaim.",
            file=sys.stderr,
        )
    failed = reap_failed or stack_failed or unknown
    return EXIT_FAILED if apply and failed else EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
