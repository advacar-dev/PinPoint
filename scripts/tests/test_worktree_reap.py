"""End-to-end tests for worktree_reap.py (PP-49x5, PP-5o7b).

The command deletes worktrees and Supabase stacks, so these tests pin the
predicates that decide what goes:

- A finished worktree is reaped only on positive proof: merged-SHA equality
  (never `merge-base --is-ancestor`: PinPoint squash-merges, so a merged tip is
  never an ancestor of `main`), or "carries nothing" (clean, zero commits ahead,
  a day old). The absence of a PR proves nothing — an agent mid-task has none.
- An orphan stack is one of PinPoint's whose checkout is gone and which Git no
  longer vouches for.
- A failed `gh` query or `supabase stack list` is UNKNOWN, never zero: it is
  reported, and nothing is removed on its strength.

Real throwaway git repositories and worktrees. `gh` and `supabase` are stubs on
PATH and `worktree_cleanup.py` is a stub: nothing here reaches GitHub or a real
stack.
"""

import json
import os
import shutil
import stat
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path

import pytest

pytestmark = pytest.mark.integration

sys.path.insert(0, str(Path(__file__).parent.parent))

import worktree_reap as reap  # noqa: E402

GH_STUB = """#!/usr/bin/env bash
printf "%s\\n" "$PWD" >> "$GH_STUB_CWDS"
if [[ -n "${GH_STUB_FAIL:-}" ]]; then
  echo "gh: could not connect to api.github.com" >&2
  exit 1
fi
branch=""
prev=""
for a in "$@"; do
  if [[ "$prev" == "--head" ]]; then branch="$a"; fi
  prev="$a"
done
file="$GH_STUB_DIR/${branch//\\//__}.json"
if [[ -f "$file" ]]; then cat "$file"; else echo "[]"; fi
"""

SUPABASE_STUB = """#!PYTHON
import json, sys, time
args = sys.argv[1:]
state = json.load(open(STATE))
time.sleep(state["sleep"])
verb = args[1]
if verb in state["fail"]:
    print(json.dumps({"error": {"message": state["fail"][verb]}}))
    sys.exit(1)
if verb == "destroy":
    stack = args[args.index("--stack") + 1]
    state["stacks"] = [s for s in state["stacks"] if s["id"] != stack]
    state["destroyed"].append(stack)
    json.dump(state, open(STATE, "w"))
print(json.dumps({"stacks": state["stacks"]}))
"""

FAKE_CLEANUP = """import json, sys
target = sys.argv[1]
open(CALLS, "a").write(target + "\\n")
print("fake cleanup ran for " + target, file=sys.stderr)
sys.exit(json.load(open(CODES)).get(target, 0))
"""


def git(*args: str, cwd: Path) -> str:
    result = subprocess.run(
        ["git", *args], cwd=cwd, capture_output=True, text=True, check=True
    )
    return result.stdout.strip()


def executable(path: Path, content: str) -> None:
    path.write_text(content)
    path.chmod(path.stat().st_mode | stat.S_IEXEC | stat.S_IXGRP | stat.S_IXOTH)


class World:
    """An origin, a checkout, its worktrees, and stubbed gh/supabase/cleanup."""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.repo = root / "repo"
        self.bin = root / "bin"
        self.gh_data = root / "ghdata"
        self.gh_cwds = root / "gh-cwds"
        self.supabase_file = root / "supabase-state.json"
        self.cleanup_calls_file = root / "cleanup-calls"
        self.cleanup_codes = root / "cleanup-codes.json"
        self.cleanup_script = root / "fake_cleanup.py"
        self.mp: pytest.MonkeyPatch
        self.capsys: pytest.CaptureFixture[str]
        for directory in (self.repo, self.bin, self.gh_data):
            directory.mkdir()
        subprocess.run(
            ["git", "init", "--bare", "-b", "main", str(root / "origin.git")],
            check=True,
            capture_output=True,
        )
        git("init", "-b", "main", cwd=self.repo)
        git("config", "user.email", "test@example.invalid", cwd=self.repo)
        git("config", "user.name", "Test", cwd=self.repo)
        git("config", "commit.gpgsign", "false", cwd=self.repo)
        git("remote", "add", "origin", str(root / "origin.git"), cwd=self.repo)
        self.commit_on_main("README.md", "hello\n")
        executable(self.bin / "gh", GH_STUB)
        executable(
            self.bin / "supabase",
            SUPABASE_STUB.replace("PYTHON", sys.executable).replace(
                "STATE", repr(str(self.supabase_file))
            ),
        )
        self.cleanup_script.write_text(
            f"CALLS = {str(self.cleanup_calls_file)!r}\n"
            f"CODES = {str(self.cleanup_codes)!r}\n" + FAKE_CLEANUP
        )
        self.fake_cleanup({})
        self.set_supabase(stacks=[], destroyed=[], fail={}, sleep=0)

    # --- git and gh ---

    def commit_on_main(self, name: str, content: str) -> None:
        (self.repo / name).parent.mkdir(parents=True, exist_ok=True)
        (self.repo / name).write_text(content)
        git("add", name, cwd=self.repo)
        git("commit", "-m", f"main: {name}", cwd=self.repo)
        git("push", "-u", "origin", "main", cwd=self.repo)

    def add_worktree(
        self, branch: str, path: Path | None = None, age_hours: float = 48
    ) -> Path:
        """A worktree on a new `branch`, or detached at origin/main for ""."""
        path = path or self.root / "worktrees" / (branch.replace("/", "__") or "head")
        path.parent.mkdir(parents=True, exist_ok=True)
        where = ["-b", branch, str(path)] if branch else ["--detach", str(path)]
        git("worktree", "add", *where, "origin/main", cwd=self.repo)
        stamp = time.time() - age_hours * 3600  # reap reads `.git`'s mtime as age
        os.utime(path / ".git", (stamp, stamp))
        return path

    def commit_in(self, worktree: Path, name: str, content: str) -> str:
        (worktree / name).write_text(content)
        git("add", name, cwd=worktree)
        git("commit", "-m", f"work: {name}", cwd=worktree)
        return git("rev-parse", "HEAD", cwd=worktree)

    def set_prs(self, branch: str, *prs: dict[str, object]) -> None:
        target = self.gh_data / f"{branch.replace('/', '__')}.json"
        target.write_text(json.dumps(list(prs)))

    def add_prototype_scaffold_to_main(self) -> None:
        self.commit_on_main("src/app/(dev)/prototype/layout.tsx", "export {};\n")
        self.commit_on_main(
            ".gitignore",
            ".prototype-mode\n"
            "/src/app/(dev)/prototype/**\n"
            "!/src/app/(dev)/prototype/layout.tsx\n",
        )

    def fake_cleanup(self, codes: dict[str, int]) -> None:
        self.cleanup_codes.write_text(json.dumps(codes))

    def cleanup_calls(self) -> list[str]:
        if not self.cleanup_calls_file.exists():
            return []
        return self.cleanup_calls_file.read_text().splitlines()

    # --- supabase ---

    def supabase(self) -> dict[str, object]:
        if not self.supabase_file.exists():
            return {}
        return json.loads(self.supabase_file.read_text())

    def set_supabase(self, **changes: object) -> None:
        self.supabase_file.write_text(json.dumps({**self.supabase(), **changes}))

    def add_stack(
        self, stack_id: str, root: Path | str, name: str = "pinpoint"
    ) -> None:
        stack = {"id": stack_id, "name": name, "project_root": str(root)}
        self.set_supabase(stacks=[*self.supabase()["stacks"], stack])  # type: ignore[misc]

    def destroyed(self) -> object:
        return self.supabase()["destroyed"]

    def run(self, *extra: str) -> tuple[int, str, str]:
        """Run reap in-process; returns (exit code, stdout, stderr)."""
        argv = ["worktree_reap.py", "--repo-dir", str(self.repo), *extra]
        self.mp.setattr(sys, "argv", argv)
        code = reap.main()
        captured = self.capsys.readouterr()
        return code, captured.out, captured.err

    def gone(self, name: str) -> str:
        """A checkout path that no longer exists."""
        return str(self.root / "gone" / name)


@pytest.fixture
def world(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> World:
    built = World(tmp_path)
    monkeypatch.setenv("PATH", f"{built.bin}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setenv("GH_STUB_DIR", str(built.gh_data))
    monkeypatch.setenv("GH_STUB_CWDS", str(built.gh_cwds))
    monkeypatch.delenv("GH_STUB_FAIL", raising=False)
    monkeypatch.setattr(reap, "CLEANUP_SCRIPT", built.cleanup_script)
    # A real /proc scan depends on the host; tests that care patch it back.
    monkeypatch.setattr(reap, "live_process_cwds", lambda: (set(), None))
    monkeypatch.chdir(tmp_path)  # the cwd guard must not see pytest's cwd
    built.mp, built.capsys = monkeypatch, capsys
    return built


def tier_of(stderr: str, branch: str) -> str:
    """Read one branch's tier back out of the report."""
    section = None
    for line in stderr.splitlines():
        for tier in (reap.TIER_REAP, reap.TIER_REVIEW, reap.TIER_KEEP):
            if line.startswith(f"{tier} ") or line.startswith(f"{tier}:"):
                section = tier
        if line.strip().startswith(f"- {branch} ["):
            assert section is not None
            return section
    raise AssertionError(f"{branch} not present in report:\n{stderr}")


def merged(number: int, sha: str) -> dict[str, object]:
    return {"number": number, "state": "MERGED", "headRefOid": sha}


# --- Finished worktrees ------------------------------------------------------


def squash_merged(w: World) -> None:
    """The regression guard: an is-ancestor implementation fails this one."""
    wt = w.add_worktree("feat/squashed")
    sha = w.commit_in(wt, "feature.py", "print(1)\n")
    w.set_prs("feat/squashed", merged(11, sha))
    w.commit_on_main("feature.py", "print(1)\n")  # the squash: same content, new SHA
    premise = subprocess.run(
        ["git", "-C", str(wt), "merge-base", "--is-ancestor", sha, "origin/main"]
    )
    assert premise.returncode != 0, "a squashed tip is not an ancestor of main"


def commits_after_merge(w: World) -> None:
    wt = w.add_worktree("feat/kept-going")
    w.set_prs("feat/kept-going", merged(12, w.commit_in(wt, "a.py", "1\n")))
    w.commit_in(wt, "b.py", "2\n")


def dirty_merged(w: World) -> None:
    wt = w.add_worktree("feat/dirty")
    w.set_prs("feat/dirty", merged(13, w.commit_in(wt, "a.py", "1\n")))
    (wt / "a.py").write_text("uncommitted\n")


def untracked_only(w: World) -> None:
    """Empty and old, but a plan doc that exists nowhere else blocks the reap."""
    (w.add_worktree("worktree-notes") / "PLAN.md").write_text("the only copy\n")


def gitignored_generated(w: World) -> None:
    """Every worktree has generated `.env.local`; if it were dirt, nothing reaps."""
    w.commit_on_main(".gitignore", ".env.local\n")
    (w.add_worktree("worktree-generated") / ".env.local").write_text("PORT=3010\n")


def prototype_layout(w: World) -> None:
    w.add_prototype_scaffold_to_main()
    w.add_worktree("worktree-proto-layout")


def prototype_marker(w: World) -> None:
    w.add_prototype_scaffold_to_main()
    wt = w.add_worktree("worktree-proto-marker")
    (wt / ".prototype-mode").write_text("# Prototype mode\n")
    assert git("status", "--porcelain", cwd=wt) == "", "premise: the marker is ignored"


def prototype_route(w: World) -> None:
    w.add_prototype_scaffold_to_main()
    wt = w.add_worktree("worktree-proto-route")
    route = wt / "src/app/(dev)/prototype/alerts/page.tsx"
    route.parent.mkdir()
    route.write_text("export default null;\n")
    assert git("status", "--porcelain", cwd=wt) == "", "premise: the route is ignored"


def open_pr(w: World) -> None:
    wt = w.add_worktree("feat/review")
    sha = w.commit_in(wt, "a.py", "1\n")
    w.set_prs("feat/review", {"number": 20, "state": "OPEN", "headRefOid": sha})


def open_outranks_merged(w: World) -> None:
    sha = w.commit_in(w.add_worktree("feat/reused"), "a.py", "1\n")
    w.set_prs(
        "feat/reused",
        merged(21, sha),
        {"number": 22, "state": "OPEN", "headRefOid": sha},
    )


def commit_without_pr(w: World) -> None:
    """An agent mid-task: commits, no PR yet. It must survive."""
    w.commit_in(w.add_worktree("feat/wip"), "wip.py", "1\n")


def closed_unmerged(w: World) -> None:
    sha = w.commit_in(w.add_worktree("feat/abandoned"), "wip.py", "1\n")
    w.set_prs("feat/abandoned", {"number": 14, "state": "CLOSED", "headRefOid": sha})


def young_empty(w: World) -> None:
    """A running agent's brand-new worktree has no commits yet."""
    w.add_worktree("worktree-just-started", age_hours=1)


def detached_empty(w: World) -> None:
    w.add_worktree("")


def live_process(w: World) -> None:
    wt = w.add_worktree("worktree-busy")
    w.mp.setattr(reap, "live_process_cwds", lambda: ({str(wt / "src")}, None))


def own_cwd(w: World) -> None:
    w.mp.chdir(w.add_worktree("worktree-self"))


def holds_another_worktree(w: World) -> None:
    outer = w.add_worktree("worktree-outer")
    (w.repo / ".git" / "info" / "exclude").write_text("nested/\n")
    git("worktree", "add", "-b", "worktree-inner", "nested/inner", cwd=outer)


Setup = Callable[[World], None]
SCENARIOS: list[tuple[Setup, str, str, str]] = [
    (squash_merged, "feat/squashed", reap.TIER_REAP, "[merged]"),
    (commits_after_merge, "feat/kept-going", reap.TIER_REVIEW, "after the merge"),
    (dirty_merged, "feat/dirty", reap.TIER_REVIEW, "working tree is dirty"),
    (untracked_only, "worktree-notes", reap.TIER_REVIEW, "working tree is dirty"),
    (gitignored_generated, "worktree-generated", reap.TIER_REAP, "[empty]"),
    (prototype_layout, "worktree-proto-layout", reap.TIER_REAP, "[empty]"),
    (prototype_marker, "worktree-proto-marker", reap.TIER_REVIEW, "dirty"),
    (prototype_route, "worktree-proto-route", reap.TIER_REVIEW, "dirty"),
    (open_pr, "feat/review", reap.TIER_KEEP, "open PR #20"),
    (open_outranks_merged, "feat/reused", reap.TIER_KEEP, "open PR #22"),
    (commit_without_pr, "feat/wip", reap.TIER_REVIEW, "1 commit(s) ahead"),
    (closed_unmerged, "feat/abandoned", reap.TIER_REVIEW, "1 commit(s) ahead"),
    (young_empty, "worktree-just-started", reap.TIER_KEEP, "created 1h ago"),
    (detached_empty, "(detached)", reap.TIER_REAP, "[empty]"),
    (live_process, "worktree-busy", reap.TIER_KEEP, "live process cwd"),
    (own_cwd, "worktree-self", reap.TIER_KEEP, "invoking process's cwd"),
    (
        holds_another_worktree,
        "worktree-outer",
        reap.TIER_KEEP,
        "contains another worktree",
    ),
]


@pytest.mark.parametrize(
    ("setup", "branch", "tier", "reason"),
    SCENARIOS,
    ids=[scenario[0].__name__ for scenario in SCENARIOS],
)
def test_classification(
    world: World,
    setup: Setup,
    branch: str,
    tier: str,
    reason: str,
) -> None:
    setup(world)

    code, _, err = world.run()

    assert code == reap.EXIT_OK, err
    assert tier_of(err, branch) == tier, err
    assert reason in err


def test_every_harness_path_is_inventoried_and_the_main_worktree_never(
    world: World,
) -> None:
    paths = {
        "claude-task": world.root / ".claude/worktrees/agent-123",
        "codex-task": world.root / ".codex/worktrees/74f7/PinPoint",
        "antigravity-task": world.root / ".gemini/antigravity/worktrees/PinPoint/x",
    }
    for branch, path in paths.items():
        world.add_worktree(branch, path)

    code, _, err = world.run()

    assert code == reap.EXIT_OK, err
    report = {line.strip() for line in err.splitlines()}
    for branch, path in paths.items():
        assert tier_of(err, branch) == reap.TIER_REAP
        assert str(path.resolve()) in report
    assert str(world.repo.resolve()) not in report


def test_gh_is_asked_from_the_repo_and_only_when_it_could_matter(world: World) -> None:
    """`gh` picks the repository from its own cwd, and this runs from anywhere:
    another repo's same-named merged branch would read as proof. A settled-empty
    worktree needs no lookup at all — that is the GitHub quota saving."""
    elsewhere = world.root / "somewhere-else"
    elsewhere.mkdir()
    world.mp.chdir(elsewhere)
    wt = world.add_worktree("feat/landed")
    world.set_prs("feat/landed", merged(50, world.commit_in(wt, "a.py", "1\n")))
    world.add_worktree("worktree-idle")

    code, _, err = world.run()

    assert code == reap.EXIT_OK, err
    assert tier_of(err, "feat/landed") == reap.TIER_REAP
    assert tier_of(err, "worktree-idle") == reap.TIER_REAP
    assert world.gh_cwds.read_text().splitlines() == [str(world.repo)]


def test_an_unreachable_gh_reaps_nothing_that_needed_it(world: World) -> None:
    """Unknown is never mergedness. The dry run still exits 0 so callers
    (such as briefings) render its full report."""
    landed = world.add_worktree("feat/landed")
    world.set_prs("feat/landed", merged(30, world.commit_in(landed, "a.py", "1\n")))
    idle = world.add_worktree("worktree-idle")
    world.mp.setenv("GH_STUB_FAIL", "1")

    code, _, err = world.run()

    assert code == reap.EXIT_OK
    assert "PR state UNKNOWN for 1 branch(es) (feat/landed)" in err
    assert "- feat/landed [PR state UNKNOWN" in err
    assert tier_of(err, "feat/landed") == reap.TIER_REVIEW
    assert tier_of(err, "worktree-idle") == reap.TIER_REAP  # asked nothing of gh

    code, out, _ = world.run("--apply")

    assert code == reap.EXIT_FAILED
    assert world.cleanup_calls() == [str(idle)]
    assert f"REAPED: {landed}" not in out


def test_apply_reaps_through_cleanup_and_a_failure_fails_the_run(world: World) -> None:
    """Cleanup's stderr is the only record of what leaked; --quiet keeps it.
    REAPED goes to stdout, the post-merge step's record of what it reaped."""
    first = world.add_worktree("worktree-a")
    second = world.add_worktree("worktree-b")
    world.commit_in(world.add_worktree("feat/wip"), "wip.py", "1\n")
    world.fake_cleanup({str(first): 1})

    code, out, err = world.run("--apply", "--quiet")

    assert code == reap.EXIT_FAILED
    assert world.cleanup_calls() == [str(first), str(second)]  # never REVIEW
    assert f"| fake cleanup ran for {first}" in err
    assert f"{first}: worktree_cleanup.py FAILED (exit 1)" in err
    assert out == f"REAPED: {second}\n"


def test_branch_scopes_the_run_to_one_worktree_and_skips_orphans(world: World) -> None:
    """The post-merge step reaps exactly the branch that just merged, nothing else."""
    target = world.add_worktree("feat/landed")
    world.set_prs("feat/landed", merged(40, world.commit_in(target, "a.py", "1\n")))
    world.add_worktree("worktree-idle")
    world.add_stack("dead", world.gone("dead"))

    code, out, _ = world.run("--apply", "--quiet", "--branch", "feat/landed")

    assert code == reap.EXIT_OK
    assert world.cleanup_calls() == [str(target)]
    assert out == f"REAPED: {target}\n"
    assert world.destroyed() == []

    code, out, err = world.run("--apply", "--quiet", "--branch", "feat/gone")

    assert (code, out, err) == (reap.EXIT_OK, "", "")


def test_quiet_prints_one_nudge_line_and_only_when_there_is_something(
    world: World,
) -> None:
    world.commit_in(world.add_worktree("feat/wip"), "wip.py", "1\n")

    assert world.run("--quiet") == (reap.EXIT_OK, "", "")

    world.add_worktree("worktree-idle")

    code, out, err = world.run("--quiet")

    assert (code, out) == (reap.EXIT_OK, "")
    assert err.splitlines() == [
        "worktree-reap: 1 finished worktree(s) and 0 orphan stack(s) reclaimable "
        "(dry-run). Run `python3 scripts/worktree_reap.py` for the report, "
        "`--apply` to reclaim."
    ]


# --- Orphan stacks -----------------------------------------------------------


def test_only_pinpoint_stacks_whose_checkout_is_gone_are_orphans(world: World) -> None:
    live = world.add_worktree("feat/live", age_hours=1)
    world.add_stack("main", world.repo)
    world.add_stack("live", live)
    world.add_stack("other-project", world.gone("another-app"), name="default")
    world.add_stack("dead", world.gone("deleted"))
    # Started with a bare `supabase start`, so without our name, but in a
    # worktree of this repository.
    world.add_stack("unnamed", world.repo / ".claude/worktrees/x", name="default")

    code, _, err = world.run()

    assert code == reap.EXIT_OK, err
    assert "2 orphan(s)" in err
    assert world.gone("deleted") in err
    assert world.destroyed() == []

    code, _, err = world.run("--apply")

    assert code == reap.EXIT_OK, err
    assert sorted(world.destroyed()) == ["dead", "unnamed"]  # type: ignore[call-overload]


def test_a_locked_unmounted_worktree_keeps_its_stack_and_a_deleted_one_does_not(
    world: World,
) -> None:
    """Both directories are missing and Git lists both; only the deleted one is
    marked prunable. A locked worktree may sit on an unmounted drive."""
    for name in ("locked", "crashed"):
        path = world.add_worktree(name, age_hours=1)
        world.add_stack(name, path)
        if name == "locked":
            git("worktree", "lock", str(path), cwd=world.repo)
        shutil.rmtree(path)

    code, _, err = world.run("--orphans-only", "--apply")

    assert code == reap.EXIT_OK, err
    assert world.destroyed() == ["crashed"]


def test_a_clone_on_an_unmounted_drive_keeps_its_stack(
    world: World, tmp_path: Path
) -> None:
    """Git knows nothing of a separate clone, so only the path can tell that its
    drive is away rather than the clone deleted."""
    volumes = tmp_path / "Volumes"
    (volumes / "Mounted").mkdir(parents=True)
    world.mp.setattr(reap, "MOUNT_PARENTS", {str(volumes)})
    world.add_stack("unmounted", volumes / "Away/code/PinPoint")
    world.add_stack("deleted", volumes / "Mounted/code/PinPoint")

    code, _, err = world.run("--orphans-only", "--apply")

    assert code == reap.EXIT_OK, err
    assert world.destroyed() == ["deleted"]


def test_an_unreadable_stack_list_is_unknown_never_zero(world: World) -> None:
    world.add_stack("dead", world.gone("dead"))
    world.set_supabase(fail={"list": "registry is corrupt"})

    code, _, err = world.run("--quiet")

    assert code == reap.EXIT_OK
    assert "UNKNOWN, not zero: Supabase stacks" in err

    code, _, err = world.run("--apply")

    assert code == reap.EXIT_FAILED
    assert "registry is corrupt" in err
    assert world.destroyed() == []


def test_a_failed_destroy_fails_the_run(world: World) -> None:
    world.add_stack("dead", world.gone("dead"))
    world.set_supabase(fail={"destroy": "Docker is not running"})

    code, _, err = world.run("--orphans-only", "--apply")

    assert code == reap.EXIT_FAILED
    assert "FAILED removing dead" in err
    assert "Docker is not running" in err
    assert "Removed 0 of 1 orphan stack(s)." in err


def test_a_dry_run_bounds_a_hung_cli(world: World) -> None:
    world.mp.setattr(reap, "REPORT_BUDGET_SECONDS", 1.0)
    world.set_supabase(sleep=30)
    started = time.monotonic()

    code, _, err = world.run("--quiet")

    assert time.monotonic() - started < 10
    assert code == reap.EXIT_OK
    assert "UNKNOWN, not zero" in err


# --- --orphans-only mode (§6.5–6.6) ------------------------------------------


def test_orphans_only_never_inspects_or_removes_live_worktrees(world: World) -> None:
    landed = world.add_worktree("feat/landed")
    world.set_prs("feat/landed", merged(60, world.commit_in(landed, "a.py", "1\n")))
    idle = world.add_worktree("worktree-idle")
    world.add_stack("idle", idle)
    world.add_stack("dead", world.gone("dead"))

    code, out, err = world.run("--orphans-only")

    assert (code, out) == (reap.EXIT_OK, ""), err
    assert "Finished worktrees" not in err
    assert "--orphans-only --apply" in err
    assert world.destroyed() == []

    code, out, err = world.run("--orphans-only", "--apply")

    assert (code, out) == (reap.EXIT_OK, ""), err
    assert not world.gh_cwds.exists()
    assert world.cleanup_calls() == []
    assert landed.exists() and idle.exists()
    assert world.destroyed() == ["dead"]
    assert "Removed 1 of 1 orphan stack(s)." in err


def test_orphans_only_quiet_nudge_and_clean_silence(world: World) -> None:
    """Live reapable worktrees stay silent; only orphans trigger the nudge."""
    world.add_worktree("worktree-idle")  # would be REAP in normal mode
    assert world.run("--orphans-only", "--quiet") == (reap.EXIT_OK, "", "")
    assert world.run("--orphans-only", "--apply", "--quiet") == (reap.EXIT_OK, "", "")

    world.add_stack("dead", world.gone("dead"))
    code, out, err = world.run("--orphans-only", "--quiet")
    assert (code, out) == (reap.EXIT_OK, "")
    assert "worktree-reap: 1 orphan stack(s) reclaimable (dry-run)" in err
    assert "--orphans-only --apply" in err


def test_orphans_only_is_mutually_exclusive_with_branch(world: World) -> None:
    with pytest.raises(SystemExit) as exc:
        world.run("--orphans-only", "--branch", "feat/x")
    assert exc.value.code == 2
