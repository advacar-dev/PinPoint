"""A plain clone works without the multi-worktree tooling, and quietly."""

import os
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).parents[2]
HOOK = REPO_ROOT / ".husky" / "post-checkout"
STACK = REPO_ROOT / "scripts" / "supabase-stack.sh"
ALARM = "ROOT CHECKOUT IS NOT ON"


@pytest.fixture
def clone(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A committed repository on `main`, with an empty HOME and no Docker."""
    # Git exports these inside a hook; they would redirect the test's commands.
    for name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"):
        monkeypatch.delenv(name, raising=False)
    (tmp_path / "home").mkdir()
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setenv("DOCKER_HOST", f"unix://{tmp_path}/no-docker.sock")
    monkeypatch.setenv("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")

    clone = tmp_path / "clone"
    (clone / "supabase").mkdir(parents=True)
    (clone / "scripts").mkdir()
    (clone / "supabase" / "config.toml.template").write_text(
        'project_id = "pinpoint"\n'
    )
    # Stands in for the real tool: running it at all is what is under test.
    (clone / "scripts" / "worktree_setup.py").write_text(
        'from pathlib import Path\nPath("setup-ran").touch()\n'
    )
    (clone / ".gitignore").write_text("supabase/config.toml\n.env.local\n")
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


def run_stack(cwd: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", str(STACK), "status"],
        cwd=cwd,
        check=False,
        capture_output=True,
        text=True,
    )


def test_switching_branches_in_a_plain_clone_is_silent(clone: Path) -> None:
    git(clone, "checkout", "-q", "-b", "feature")
    assert run_hook(clone) == ""
    assert not (clone / "setup-ran").exists()


def test_multi_worktree_machine_keeps_the_root_checkout_alarm(clone: Path) -> None:
    manifest = Path(os.environ["HOME"]) / ".config/pinpoint/worktree-slots.json"
    manifest.parent.mkdir(parents=True)
    manifest.write_text("{}")

    assert ALARM not in run_hook(clone)
    git(clone, "checkout", "-q", "-b", "feature")
    assert ALARM in run_hook(clone)


def test_linked_worktree_still_runs_worktree_setup(clone: Path) -> None:
    linked = clone.parent / "linked"
    git(clone, "worktree", "add", "-q", "-b", "feature", str(linked))
    assert ALARM not in run_hook(linked)
    assert (linked / "setup-ran").exists()


def test_stack_uses_the_committed_config_in_a_plain_clone(clone: Path) -> None:
    (clone / ".env.local").touch()
    result = run_stack(clone)
    assert result.returncode == 0, result.stderr
    assert "project:  pinpoint" in result.stdout
    template = clone / "supabase" / "config.toml.template"
    assert (clone / "supabase" / "config.toml").resolve() == template.resolve()
    assert git(clone, "status", "--porcelain") == ""


def test_stack_leaves_an_existing_config_alone(clone: Path) -> None:
    (clone / ".env.local").touch()
    config = clone / "supabase" / "config.toml"
    config.write_text('project_id = "mine"\n')
    assert "project:  mine" in run_stack(clone).stdout
    assert not config.is_symlink()
    assert config.read_text() == 'project_id = "mine"\n'


def test_stack_refuses_a_linked_worktree_without_generated_config(
    clone: Path,
) -> None:
    linked = clone.parent / "linked"
    git(clone, "worktree", "add", "-q", "-b", "feature", str(linked))
    (linked / ".env.local").touch()
    result = run_stack(linked)
    assert result.returncode == 1
    assert "worktree_setup.py" in result.stderr
    assert not (linked / "supabase" / "config.toml").is_symlink()


def test_stack_names_the_env_file_to_copy(clone: Path) -> None:
    result = run_stack(clone)
    assert result.returncode == 1
    assert "cp .env.example .env.local" in result.stderr
