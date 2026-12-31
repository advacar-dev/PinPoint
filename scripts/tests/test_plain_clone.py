"""A plain clone works without the multi-worktree tooling, and quietly."""

import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).parents[2]
HOOK = REPO_ROOT / ".husky" / "post-checkout"
ALARM = "ROOT CHECKOUT IS NOT ON"


@pytest.fixture
def clone(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A committed repository on `main`, with an empty HOME."""
    # Git exports these inside a hook; they would redirect the test's commands.
    for name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"):
        monkeypatch.delenv(name, raising=False)
    (tmp_path / "home").mkdir()
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setenv("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")

    clone = tmp_path / "clone"
    (clone / "scripts").mkdir(parents=True)
    # Stands in for the real tool: running it at all is what is under test.
    (clone / "scripts" / "worktree_setup.py").write_text(
        'from pathlib import Path\nPath("setup-ran").touch()\n'
    )
    git(clone, "init", "-q", "-b", "main")
    git(clone, "add", ".")
    git(clone, "commit", "-qm", "init")
    return clone


def git(cwd: Path, *args: str) -> str:
    identity = ["-c", "user.name=t", "-c", "user.email=t@example.com"]
    return subprocess.run(
        ["git", *identity, *args], cwd=cwd, check=True, capture_output=True, text=True
    ).stdout


def run_hook(cwd: Path) -> str:
    result = subprocess.run(
        ["sh", str(HOOK), "0" * 40, "0" * 40, "1"],
        cwd=cwd,
        check=True,
        capture_output=True,
        text=True,
    )
    return result.stdout + result.stderr


def test_switching_branches_in_a_plain_clone_is_silent(clone: Path) -> None:
    git(clone, "checkout", "-q", "-b", "feature")
    assert run_hook(clone) == ""
    assert not (clone / "setup-ran").exists()


def test_a_clone_with_linked_worktrees_keeps_the_root_checkout_alarm(
    clone: Path,
) -> None:
    linked = clone.parent / "linked"
    git(clone, "worktree", "add", "-q", "-b", "other", str(linked))
    assert ALARM not in run_hook(clone)

    git(clone, "checkout", "-q", "-b", "feature")
    assert ALARM in run_hook(clone)

    git(clone, "worktree", "remove", "--force", str(linked))
    assert ALARM not in run_hook(clone)


def test_linked_worktree_still_runs_worktree_setup(clone: Path) -> None:
    linked = clone.parent / "linked"
    git(clone, "worktree", "add", "-q", "-b", "feature", str(linked))
    assert ALARM not in run_hook(linked)
    assert (linked / "setup-ran").exists()
