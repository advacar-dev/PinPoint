"""Regression tests for the Husky pre-commit hook guards."""

import os
import shutil
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).parent.parent.parent
HOOK_PATH = REPO_ROOT / ".husky" / "pre-commit"

LEFT_MARKER = "<" * 7
MID_MARKER = "=" * 7
RIGHT_MARKER = ">" * 7


def _init_repo(tmp_path: Path) -> tuple[Path, Path, dict[str, str]]:
    """Create an isolated git repo on a feature branch with stubbed pnpm."""
    repo = tmp_path / "repo"
    bin_dir = tmp_path / "bin"
    pnpm_log = tmp_path / "pnpm.log"
    repo.mkdir(parents=True)
    bin_dir.mkdir(parents=True)

    pnpm_stub = bin_dir / "pnpm"
    pnpm_stub.write_text(f'#!/bin/sh\nprintf \'%s\\n\' "$*" >> "{pnpm_log}"\nexit 0\n')
    pnpm_stub.chmod(0o755)

    env = os.environ.copy()
    fake_home = tmp_path / "home"
    fake_home.mkdir(parents=True, exist_ok=True)
    env["HOME"] = str(fake_home)
    env["PATH"] = f"{bin_dir}:{env['PATH']}"
    env["HUSKY"] = "0"

    subprocess.run(
        ["git", "init", "-b", "feat/test-hook"],
        cwd=repo,
        env=env,
        check=True,
        capture_output=True,
    )
    subprocess.run(
        ["git", "config", "user.email", "test@example.invalid"],
        cwd=repo,
        env=env,
        check=True,
    )
    subprocess.run(
        ["git", "config", "user.name", "Test User"], cwd=repo, env=env, check=True
    )

    (repo / "README.md").write_text("# Initial\n")
    subprocess.run(
        ["git", "add", "README.md"],
        cwd=repo,
        env=env,
        check=True,
    )
    subprocess.run(
        ["git", "commit", "-m", "initial"],
        cwd=repo,
        env=env,
        check=True,
        capture_output=True,
    )

    return repo, pnpm_log, env


def _run_hook(repo: Path, env: dict[str, str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["sh", str(HOOK_PATH)],
        cwd=repo,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )


def test_rejects_staged_markdown_table_conflict_before_lint_staged(
    tmp_path: Path,
) -> None:
    repo, pnpm_log, env = _init_repo(tmp_path)
    spec = repo / "docs" / "spec.md"
    spec.parent.mkdir(parents=True)
    spec.write_text(
        "| Change | Date |\n"
        "| ------ | ---- |\n"
        f"{LEFT_MARKER} HEAD\n"
        "| Row A  | 2026 |\n"
        f"{MID_MARKER}\n"
        "| Row B  | 2026 |\n"
        f"{RIGHT_MARKER} origin/main\n"
    )
    subprocess.run(["git", "add", "docs/spec.md"], cwd=repo, env=env, check=True)

    result = _run_hook(repo, env)

    assert result.returncode == 1
    assert "docs/spec.md" in result.stderr
    assert LEFT_MARKER in result.stderr
    assert RIGHT_MARKER in result.stderr
    assert not pnpm_log.exists(), (
        f"lint-staged should not have run: {pnpm_log.read_text()}"
    )


def test_passes_clean_staged_markdown_with_setext_heading(tmp_path: Path) -> None:
    repo, pnpm_log, env = _init_repo(tmp_path)
    doc = repo / "notes.md"
    doc.write_text(f"Heading\n{MID_MARKER}\n\nBody text with trailing space  \n---\n")
    subprocess.run(["git", "add", "notes.md"], cwd=repo, env=env, check=True)

    result = _run_hook(repo, env)

    assert result.returncode == 0, result.stderr
    assert "exec lint-staged" in pnpm_log.read_text()


def test_allows_removing_preexisting_conflict_markers(tmp_path: Path) -> None:
    repo, pnpm_log, env = _init_repo(tmp_path)
    doc = repo / "broken.md"
    doc.write_text(
        f"{LEFT_MARKER} HEAD\nold\n{MID_MARKER}\nnew\n{RIGHT_MARKER} origin/main\n"
    )
    subprocess.run(["git", "add", "broken.md"], cwd=repo, env=env, check=True)
    subprocess.run(
        ["git", "commit", "-m", "fixture"],
        cwd=repo,
        env=env,
        check=True,
        capture_output=True,
    )

    doc.write_text("resolved\n")
    subprocess.run(["git", "add", "broken.md"], cwd=repo, env=env, check=True)

    result = _run_hook(repo, env)

    assert result.returncode == 0, result.stderr
    assert "exec lint-staged" in pnpm_log.read_text()


def test_added_plus_plus_line_does_not_clobber_reported_filename(
    tmp_path: Path,
) -> None:
    repo, pnpm_log, env = _init_repo(tmp_path)
    doc = repo / "docs" / "notes.md"
    doc.parent.mkdir(parents=True)
    doc.write_text(f"++ not a header\n{LEFT_MARKER} HEAD\n{RIGHT_MARKER} origin/main\n")
    subprocess.run(["git", "add", "docs/notes.md"], cwd=repo, env=env, check=True)

    result = _run_hook(repo, env)

    assert result.returncode == 1
    assert "docs/notes.md: " in result.stderr
    assert "not a header:" not in result.stderr
    assert not pnpm_log.exists()


def test_git_diff_failure_fails_closed_before_lint_staged(tmp_path: Path) -> None:
    repo, pnpm_log, env = _init_repo(tmp_path)
    real_git = shutil.which("git")
    assert real_git is not None

    fail_bin = tmp_path / "fail-bin"
    fail_bin.mkdir()
    git_wrapper = fail_bin / "git"
    git_wrapper.write_text(
        f'#!/bin/sh\nfor arg in "$@"; do\n'
        '  if [ "$arg" = "diff" ]; then echo "simulated diff failure" >&2; exit 2; fi\n'
        f'done\nexec "{real_git}" "$@"\n'
    )
    git_wrapper.chmod(0o755)

    fail_env = dict(env)
    fail_env["PATH"] = f"{fail_bin}:{env['PATH']}"

    result = _run_hook(repo, fail_env)

    assert result.returncode == 2
    assert "simulated diff failure" in result.stderr
    assert not pnpm_log.exists()


@pytest.mark.parametrize("branch", ["feat/test-hook", "main"])
def test_commit_in_main_clone_with_linked_worktree_is_accepted(
    tmp_path: Path, branch: str
) -> None:
    repo, pnpm_log, env = _init_repo(tmp_path)
    subprocess.run(
        ["git", "worktree", "add", "-b", "linked", str(tmp_path / "linked")],
        cwd=repo,
        env=env,
        check=True,
        capture_output=True,
    )
    subprocess.run(
        ["git", "checkout", "-B", branch],
        cwd=repo,
        env=env,
        check=True,
        capture_output=True,
    )

    # Install the hook so that a real `git commit` runs it.
    hooks = tmp_path / "hooks"
    hooks.mkdir()
    installed = hooks / "pre-commit"
    installed.write_text(f'#!/bin/sh\nexec sh "{HOOK_PATH}"\n')
    installed.chmod(0o755)
    (repo / "change.txt").write_text("change\n")
    subprocess.run(["git", "add", "change.txt"], cwd=repo, env=env, check=True)

    result = subprocess.run(
        ["git", "-c", f"core.hooksPath={hooks}", "commit", "-m", "change"],
        cwd=repo,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == 0, result.stderr
    assert "exec lint-staged" in pnpm_log.read_text()
