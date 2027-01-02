"""Tests for worktree_cleanup.py, the one teardown entry point.

Two silent failures it has shipped, and must not again: exit 0 for a path that
isn't there while its stack or registration is still around (PP-omz3), and a
stack that could not be listed or destroyed read as "no stack" (PP-3w4g).

Real throwaway Git repositories. The Supabase CLI calls are replaced at
`list_stacks` / `destroy_stack`; test_supabase_stack.py covers those.
"""

import io
import json
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))

import worktree_cleanup as cleanup  # noqa: E402
from supabase_stack import Stack, StackError  # noqa: E402


def git(cwd: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", *args], cwd=cwd, check=True, capture_output=True, text=True
    )
    return result.stdout


def _run_main(monkeypatch: pytest.MonkeyPatch, target: Path | str) -> int:
    monkeypatch.setattr(sys, "argv", ["worktree_cleanup.py", str(target)])
    return cleanup.main()


class Stacks:
    """The machine's stacks, and what happened to them."""

    def __init__(self) -> None:
        self.present: list[Stack] = []
        self.destroyed: list[str] = []
        self.list_error: str | None = None
        self.destroy_error: str | None = None

    def add(self, stack_id: str, root: Path, name: str = "pinpoint") -> None:
        self.present.append(Stack(id=stack_id, name=name, root=str(root)))

    def list(self) -> list[Stack]:
        if self.list_error:
            raise StackError(self.list_error)
        return list(self.present)

    def destroy(self, stack: Stack) -> None:
        if self.destroy_error:
            raise StackError(self.destroy_error)
        self.present.remove(stack)
        self.destroyed.append(stack.id)


@pytest.fixture
def stacks(monkeypatch: pytest.MonkeyPatch) -> Stacks:
    built = Stacks()
    monkeypatch.setattr(cleanup, "list_stacks", built.list)
    monkeypatch.setattr(cleanup, "destroy_stack", built.destroy)
    return built


@pytest.fixture
def repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A main checkout, holding the script whose repository cleanup asks about."""
    repo = tmp_path.resolve() / "repo"
    (repo / "scripts").mkdir(parents=True)
    git(repo, "init", "-q", "-b", "main")
    git(
        repo,
        *("-c", "user.name=T", "-c", "user.email=t@example.invalid"),
        *("-c", "commit.gpgsign=false"),
        *("commit", "-q", "--allow-empty", "-m", "x"),
    )
    monkeypatch.setattr(cleanup, "__file__", str(repo / "scripts/worktree_cleanup.py"))
    return repo


@pytest.fixture
def worktree(repo: Path) -> Path:
    path = repo / ".claude" / "worktrees" / "agent-alpha"
    git(repo, "worktree", "add", "-q", "-b", "agent-alpha", str(path))
    return path


class TestInterfaces:
    def test_direct_absolute_path_uses_the_shared_teardown(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        target = (tmp_path / "absolute-worktree").resolve()
        called: list[Path] = []
        monkeypatch.setattr(
            cleanup,
            "cleanup_worktree",
            lambda path: called.append(path) or cleanup.EXIT_OK,
        )

        assert _run_main(monkeypatch, target) == cleanup.EXIT_OK
        assert called == [target]

    def test_direct_relative_path_is_resolved_before_teardown(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        called: list[Path] = []
        monkeypatch.chdir(tmp_path)
        monkeypatch.setattr(
            cleanup,
            "cleanup_worktree",
            lambda path: called.append(path) or cleanup.EXIT_OK,
        )

        assert _run_main(monkeypatch, "relative-worktree") == cleanup.EXIT_OK
        assert called == [(tmp_path / "relative-worktree").resolve()]

    def test_claude_payload_uses_the_shared_teardown(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        target = (tmp_path / ".claude" / "worktrees" / "agent-123").resolve()
        called: list[Path] = []
        monkeypatch.setattr(sys, "argv", ["worktree_cleanup.py", "--claude-hook"])
        monkeypatch.setattr(
            sys, "stdin", io.StringIO(json.dumps({"worktree_path": str(target)}))
        )
        monkeypatch.setattr(
            cleanup,
            "cleanup_worktree",
            lambda path: called.append(path) or cleanup.EXIT_OK,
        )

        assert cleanup.main() == cleanup.EXIT_OK
        assert called == [target]

    @pytest.mark.parametrize(
        "payload",
        [
            "",
            "{not json",
            "null",
            "[]",
            "{}",
            '{"worktree_path": null}',
            '{"worktree_path": ""}',
        ],
    )
    def test_malformed_or_missing_claude_payload_is_a_usage_error(
        self,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
        payload: str,
    ) -> None:
        monkeypatch.setattr(sys, "argv", ["worktree_cleanup.py", "--claude-hook"])
        monkeypatch.setattr(sys, "stdin", io.StringIO(payload))
        monkeypatch.setattr(
            cleanup,
            "cleanup_worktree",
            lambda _path: pytest.fail("invalid payload must not start teardown"),
        )

        assert cleanup.main() == cleanup.EXIT_FAILED
        assert "Invalid Claude WorktreeRemove payload" in capsys.readouterr().err


class TestMissingTarget:
    def test_nothing_left_anywhere_is_an_idempotent_success(
        self,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
        repo: Path,
        stacks: Stacks,
    ) -> None:
        assert _run_main(monkeypatch, repo.parent / "gone") == cleanup.EXIT_OK
        assert "already cleaned up" in capsys.readouterr().err

    def test_a_remaining_stack_or_registration_is_not_success(
        self,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
        worktree: Path,
        stacks: Stacks,
    ) -> None:
        stacks.add("aaa", worktree)
        worktree.rename(worktree.with_name("moved-away"))

        assert _run_main(monkeypatch, worktree) == cleanup.EXIT_FAILED

        err = capsys.readouterr().err
        assert "registered as a worktree" in err
        assert "its Supabase stack still exists" in err
        assert "worktree_reap.py --orphans-only --apply" in err
        assert stacks.destroyed == []

    def test_unreadable_state_is_unknown_not_clean(
        self,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
        tmp_path: Path,
        stacks: Stacks,
    ) -> None:
        not_a_repo = tmp_path / "plain" / "scripts" / "worktree_cleanup.py"
        not_a_repo.parent.mkdir(parents=True)
        monkeypatch.setattr(cleanup, "__file__", str(not_a_repo))
        stacks.list_error = "the CLI crashed"

        assert _run_main(monkeypatch, tmp_path / "gone") == cleanup.EXIT_FAILED

        err = capsys.readouterr().err
        assert "`git worktree list` could not be read" in err
        assert "UNKNOWN (the CLI crashed)" in err


class TestTeardown:
    def test_destroys_only_its_own_stack_and_removes_the_worktree(
        self,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
        repo: Path,
        worktree: Path,
        stacks: Stacks,
    ) -> None:
        stacks.add("mine", worktree)
        stacks.add("mine-too", worktree, name="default")
        stacks.add("main", repo)
        stacks.add("sibling", worktree.with_name("agent-alpha-2"))
        # A caller may run cleanup from inside the worktree it removes, and
        # agent runtimes can leave theirs locked.
        monkeypatch.chdir(worktree)
        git(repo, "worktree", "lock", str(worktree))

        assert _run_main(monkeypatch, ".") == cleanup.EXIT_OK

        assert stacks.destroyed == ["mine", "mine-too"]
        assert not worktree.exists()
        assert str(worktree) not in git(repo, "worktree", "list")
        assert f"Cleaned up worktree: {worktree}" in capsys.readouterr().err

    def test_a_worktree_that_never_started_a_stack_needs_no_cli(
        self,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
        worktree: Path,
        stacks: Stacks,
    ) -> None:
        stacks.list_error = "the Supabase CLI is not installed"

        assert _run_main(monkeypatch, worktree) == cleanup.EXIT_OK

        assert not worktree.exists()
        assert (
            "Warning: could not check for a Supabase stack" in capsys.readouterr().err
        )

    @pytest.mark.parametrize("step", ["list_error", "destroy_error"])
    def test_a_stack_that_cant_be_handled_keeps_the_worktree(
        self,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
        worktree: Path,
        stacks: Stacks,
        step: str,
    ) -> None:
        stacks.add("mine", worktree)
        if step == "list_error":
            (worktree / ".env.local").touch()  # written by the stack's first start
        setattr(stacks, step, "Docker is not running")

        assert _run_main(monkeypatch, worktree) == cleanup.EXIT_FAILED

        assert worktree.exists()
        err = capsys.readouterr().err
        assert "Docker is not running" in err
        assert "Keeping the worktree" in err

    def test_a_directory_without_git_marker_is_kept_and_incomplete(
        self,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
        worktree: Path,
        stacks: Stacks,
    ) -> None:
        (worktree / ".git").unlink()
        (worktree / "notes.md").write_text("the only copy")
        stacks.add("mine", worktree)

        assert _run_main(monkeypatch, worktree) == cleanup.EXIT_FAILED

        assert (worktree / "notes.md").exists()
        assert stacks.destroyed == ["mine"]
        err = capsys.readouterr().err
        assert "INCOMPLETE" in err
        assert "Cleaned up worktree" not in err

    def test_a_failed_git_removal_is_reported(
        self,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
        worktree: Path,
        stacks: Stacks,
    ) -> None:
        real_run = subprocess.run

        def run(args: list[str], **kwargs: object) -> object:
            if "remove" in args:
                return subprocess.CompletedProcess(args, 1, "", "fatal: busy")
            return real_run(args, **kwargs)  # type: ignore[call-overload]

        monkeypatch.setattr(cleanup.subprocess, "run", run)

        assert _run_main(monkeypatch, worktree) == cleanup.EXIT_FAILED
        err = capsys.readouterr().err
        assert "fatal: busy" in err
        assert "Cleaned up worktree" not in err

    def test_main_worktree_is_refused(
        self,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
        repo: Path,
        stacks: Stacks,
    ) -> None:
        stacks.add("main", repo)

        assert _run_main(monkeypatch, repo) == cleanup.EXIT_FAILED
        assert "Refusing to clean up the main worktree" in capsys.readouterr().err
        assert stacks.destroyed == []

    def test_a_worktree_containing_another_is_refused_before_any_teardown(
        self,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
        repo: Path,
        worktree: Path,
        stacks: Stacks,
    ) -> None:
        stacks.add("mine", worktree)
        inner = worktree / ".claude" / "worktrees" / "inner"
        git(repo, "worktree", "add", "-q", "-b", "inner", str(inner))

        assert _run_main(monkeypatch, worktree) == cleanup.EXIT_FAILED
        assert str(inner) in capsys.readouterr().err
        assert stacks.destroyed == []
        assert inner.exists()

        # Once the inner one is gone, even without `git worktree prune`, and with
        # a sibling whose name starts the same, nothing blocks.
        git(repo, "worktree", "add", "-q", "-b", "x", f"{worktree}-2")
        inner.rename(repo.parent / "elsewhere")
        assert _run_main(monkeypatch, worktree) == cleanup.EXIT_OK

    def test_an_unreadable_worktree_list_refuses_before_any_teardown(
        self,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
        worktree: Path,
        stacks: Stacks,
    ) -> None:
        stacks.add("mine", worktree)
        (worktree / ".git").write_text("gitdir: /nowhere\n")

        assert _run_main(monkeypatch, worktree) == cleanup.EXIT_FAILED
        assert "could not check for worktrees nested" in capsys.readouterr().err
        assert stacks.destroyed == []

    def test_missing_argument_is_a_usage_error(
        self, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
    ) -> None:
        monkeypatch.setattr(sys, "argv", ["worktree_cleanup.py"])

        assert cleanup.main() == cleanup.EXIT_FAILED
        assert "Usage:" in capsys.readouterr().err
