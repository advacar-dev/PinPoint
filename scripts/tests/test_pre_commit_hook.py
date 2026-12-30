"""Regression tests for the Husky pre-commit hook guards."""

import os
import shutil
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).parent.parent.parent
HOOK_PATH = REPO_ROOT / ".husky" / "pre-commit"
PROTOTYPE_GUARD_PATH = REPO_ROOT / "scripts" / "hooks" / "prototype-clean-guard.sh"

LEFT_MARKER = "<" * 7
MID_MARKER = "=" * 7
RIGHT_MARKER = ">" * 7


def _init_repo(tmp_path: Path) -> tuple[Path, Path, dict[str, str]]:
    """Create an isolated git repo on a feature branch with stubbed pnpm and bd."""
    repo = tmp_path / "repo"
    bin_dir = tmp_path / "bin"
    pnpm_log = tmp_path / "pnpm.log"
    (repo / "scripts" / "hooks").mkdir(parents=True)
    bin_dir.mkdir(parents=True)

    shutil.copy2(
        PROTOTYPE_GUARD_PATH, repo / "scripts" / "hooks" / "prototype-clean-guard.sh"
    )

    pnpm_stub = bin_dir / "pnpm"
    pnpm_stub.write_text(f'#!/bin/sh\nprintf \'%s\\n\' "$*" >> "{pnpm_log}"\nexit 0\n')
    bd_stub = bin_dir / "bd"
    bd_stub.write_text("#!/bin/sh\nexit 0\n")
    for executable in (pnpm_stub, bd_stub):
        executable.chmod(0o755)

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
        ["git", "add", "README.md", "scripts/hooks/prototype-clean-guard.sh"],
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


def test_blocks_root_checkout_detached_head_when_worktree_manifest_exists(
    tmp_path: Path,
) -> None:
    repo, pnpm_log, env = _init_repo(tmp_path)
    slot_manifest = Path(env["HOME"]) / ".config" / "pinpoint" / "worktree-slots.json"
    slot_manifest.parent.mkdir(parents=True, exist_ok=True)
    slot_manifest.write_text("{}\n")

    # Detach HEAD in the root checkout (.git is a directory) — branch is "HEAD", not "main".
    subprocess.run(
        ["git", "checkout", "--detach", "HEAD"],
        cwd=repo,
        env=env,
        check=True,
        capture_output=True,
    )
    (repo / "detached.txt").write_text("change\n")
    subprocess.run(["git", "add", "detached.txt"], cwd=repo, env=env, check=True)

    root_result = _run_hook(repo, env)

    assert root_result.returncode == 1
    assert "root checkout" in root_result.stderr
    assert not pnpm_log.exists()

    # A linked worktree (.git is a file) on a feature branch still passes.
    linked_wt = tmp_path / "linked-wt"
    subprocess.run(
        ["git", "worktree", "add", "-b", "feat/linked-ok", str(linked_wt), "HEAD"],
        cwd=repo,
        env=env,
        check=True,
        capture_output=True,
    )
    assert (linked_wt / ".git").is_file()
    (linked_wt / "ok.txt").write_text("change\n")
    subprocess.run(["git", "add", "ok.txt"], cwd=linked_wt, env=env, check=True)

    wt_result = _run_hook(linked_wt, env)

    assert wt_result.returncode == 0, wt_result.stderr
    assert "exec lint-staged" in pnpm_log.read_text()
