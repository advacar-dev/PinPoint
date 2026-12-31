#!/usr/bin/env python3
"""
Worktree cleanup — the single teardown entry point for PinPoint worktrees.

Destroys the worktree's Supabase stack and its data, then removes and prunes the
Git worktree. Call it directly with one worktree path, or use `--claude-hook` to
read Claude Code's `worktree_path` JSON field from stdin.

Exit 0 means the teardown is complete; 1 means anything else — a refusal, a
failure, or something left behind — with the reason on stderr. The caller
(Claude Code's WorktreeRemove hook) has no other way to learn that a worktree
leaked. Two rules follow from that, both of them regressions we have shipped:

- **A missing target is never a silent success** (PP-omz3). Exit 0 for a path
  that isn't there requires evidence of a clean state: no Git registration and
  no Supabase stack.
- **Unknown is never zero** (PP-3w4g). When the Supabase CLI can't list or
  destroy the stack (Docker is down, say), the worktree is kept, so the same
  command finishes the job later.
"""

import json
import os
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from supabase_stack import (  # noqa: E402
    StackError,
    destroy_stack,
    list_stacks,
    may_have_stack,
    stacks_in,
)
from worktree_setup import list_worktrees, nested_worktrees  # noqa: E402

ORPHAN_HINT = "python3 scripts/worktree_reap.py --orphans-only --apply"

#: Everything cleaned up (or verifiably nothing to clean up).
EXIT_OK = 0
#: Anything else: a usage error, a refusal (main worktree, a worktree that
#: contains another, a stack that can't be destroyed), a failed removal, or a
#: missing target with residue. stderr says which.
EXIT_FAILED = 1


def fail(message: str) -> int:
    print(message, file=sys.stderr)
    return EXIT_FAILED


def registered_worktree_paths() -> set[str] | None:
    """Paths git still knows as worktrees, or None if git can't be asked.

    Includes prunable registrations — a `rm -rf`'d worktree stays listed until
    `git worktree prune` runs, and that lingering registration is exactly the
    residue that makes "the directory is gone" not mean "cleanup happened".
    """
    repo_dir = Path(__file__).resolve().parent.parent
    try:
        worktrees = list_worktrees(repo_dir)
    except (OSError, subprocess.CalledProcessError):
        return None
    return {os.path.realpath(path) for path in worktrees}


def main_worktree_path(worktree_path: Path) -> Path | None:
    """Return Git's main worktree, which remains usable after target removal."""
    try:
        worktrees = list_worktrees(worktree_path)
    except (OSError, subprocess.CalledProcessError):
        return None
    main = next(iter(worktrees), None)
    return Path(main).resolve() if main is not None else None


def report_missing_target(worktree_path: Path) -> int:
    """Adjudicate a target path that isn't on disk (PP-omz3).

    Exit 0 only for a repeated run: no Git registration and no stack left.
    Anything else is an error, because nothing was reclaimed.
    """
    residue: list[str] = []
    registered = registered_worktree_paths()
    if registered is None:
        residue.append("`git worktree list` could not be read")
    elif str(worktree_path) in registered:
        residue.append("git still has it registered as a worktree")
    try:
        if stacks_in(worktree_path, list_stacks()):
            residue.append("its Supabase stack still exists")
    except StackError as exc:
        residue.append(f"its Supabase stack is UNKNOWN ({exc})")

    if not residue:
        # A mistyped path looks the same, hence the nudge.
        print(
            f"{worktree_path} does not exist and has no Supabase stack or git "
            "worktree registration — already cleaned up, nothing to do. (If you "
            "expected a worktree here, re-check the path.)",
            file=sys.stderr,
        )
        return EXIT_OK

    return fail(
        f"Error: {worktree_path} does not exist, but cleanup is NOT complete — "
        f"{'; '.join(residue)}. Nothing was reclaimed. Check the path you passed, "
        "then re-run with the real path, or run `git worktree prune` and "
        f"`{ORPHAN_HINT}`."
    )


def cleanup_worktree(worktree_path: Path) -> int:
    """Perform the complete ordered teardown for one additional worktree."""

    if not worktree_path.is_dir():
        return report_missing_target(worktree_path)

    # Inside the main worktree .git is a directory; inside an additional one it
    # is a file. A caller that misidentified the path would otherwise delete the
    # main checkout's database.
    git_marker = worktree_path / ".git"
    if git_marker.is_dir():
        return fail(
            f"Refusing to clean up the main worktree at {worktree_path}. "
            "worktree_cleanup.py is for additional (git worktree add) worktrees only."
        )

    # `git worktree remove` deletes a worktree nested inside the target without a
    # word, because .claude/worktrees is gitignored. Refuse before touching the
    # stack, so a refusal leaves it running.
    if git_marker.is_file():
        try:
            nested = nested_worktrees(worktree_path, list_worktrees(worktree_path))
        except (OSError, subprocess.CalledProcessError) as exc:
            detail = str(getattr(exc, "stderr", "") or exc).strip()
            return fail(
                f"Refusing to clean up {worktree_path}: could not check for "
                f"worktrees nested inside it ({detail})."
            )
        if nested:
            return fail(
                f"Refusing to clean up {worktree_path}: it contains other "
                f"worktrees, which would be deleted with it: {', '.join(nested)}. "
                "Clean those up first, or move them out with `git worktree move`."
            )

    keeping = "Keeping the worktree; fix that and re-run."
    try:
        stacks = stacks_in(worktree_path, list_stacks())
    except StackError as exc:
        if may_have_stack(worktree_path):
            return fail(
                f"Refusing to remove {worktree_path}: could not check for its "
                f"Supabase stack ({exc}). {keeping}"
            )
        print(
            f"Warning: could not check for a Supabase stack ({exc}). No stack was "
            "ever started in this worktree, so removing it anyway.",
            file=sys.stderr,
        )
        stacks = []
    try:
        for stack in stacks:
            print(f"Destroying Supabase stack {stack.id[:12]}...", file=sys.stderr)
            destroy_stack(stack)
    except StackError as exc:
        return fail(
            f"Refusing to remove {worktree_path}: its Supabase stack could not be "
            f"destroyed ({exc}). {keeping}"
        )

    if not git_marker.is_file():
        # A half-deleted worktree (PP-qlzu). Git can't remove it, and whatever is
        # left in the directory may be someone's work.
        return fail(
            f"{worktree_path} has no .git file, so Git can't remove it — cleanup is "
            "INCOMPLETE. Its Supabase stack is gone. Preserve anything needed from "
            "the directory, delete it by hand, then run `git worktree prune`."
        )

    control_worktree = main_worktree_path(worktree_path)
    if control_worktree is None:
        return fail(f"Failed to locate Git's main worktree for {worktree_path}.")
    git = ["git", "-C", str(control_worktree), "worktree"]

    # Unlock first. Claude Code agent runtimes lock worktrees while in use,
    # and the lock persists after the agent finishes; `git worktree remove
    # --force` does NOT bypass these locks. Unlock errors (e.g., "not locked")
    # are harmless and intentionally ignored.
    subprocess.run([*git, "unlock", str(worktree_path)], capture_output=True)
    result = subprocess.run(
        [*git, "remove", "--force", str(worktree_path)], capture_output=True, text=True
    )
    if result.returncode != 0:
        return fail(
            f"Failed to remove worktree {worktree_path}: {result.stderr.strip()}"
        )
    subprocess.run([*git, "prune"], capture_output=True)

    print(f"Cleaned up worktree: {worktree_path}", file=sys.stderr)
    return EXIT_OK


def target_from_cli() -> Path | None:
    """Parse the direct or Claude hook interface, reporting usage errors."""
    args = sys.argv[1:]
    if args == ["--claude-hook"]:
        try:
            payload = json.load(sys.stdin)
        except (json.JSONDecodeError, OSError) as exc:
            print(f"Invalid Claude WorktreeRemove payload: {exc}", file=sys.stderr)
            return None
        if not isinstance(payload, dict):
            print(
                "Invalid Claude WorktreeRemove payload: expected an object.",
                file=sys.stderr,
            )
            return None
        raw_path = payload.get("worktree_path")
        if not isinstance(raw_path, str) or not raw_path.strip():
            print(
                "Invalid Claude WorktreeRemove payload: missing worktree_path.",
                file=sys.stderr,
            )
            return None
        return Path(raw_path).resolve()

    if len(args) == 1 and args[0] != "--claude-hook":
        return Path(args[0]).resolve()

    print(
        "Usage: worktree_cleanup.py <worktree-path> | --claude-hook",
        file=sys.stderr,
    )
    return None


def main() -> int:
    worktree_path = target_from_cli()
    if worktree_path is None:
        return EXIT_FAILED
    return cleanup_worktree(worktree_path)


if __name__ == "__main__":
    sys.exit(main())
