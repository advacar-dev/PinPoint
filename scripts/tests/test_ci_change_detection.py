"""Tests for CI change detection rules in .github/workflows/ci.yml.

Verifies that PRs touching only developer tooling — Python/shell scripts, Python
tests, agent configs, linters, data files (.sql/.json/.txt) under scripts/, or
non-PR workflows — bypass expensive E2E, Supabase integration, and build suites,
while real website changes, CI changes, TypeScript unit tests, TS/JS scripts, and
package.json continue to run the required CI suites (PP-9jar).
"""

import os
import re
import subprocess
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import pytest
import yaml

REPO_ROOT = Path(__file__).parent.parent.parent
CI_YML_PATH = REPO_ROOT / ".github" / "workflows" / "ci.yml"


@lru_cache(maxsize=None)
def _glob_to_regex(glob: str) -> re.Pattern[str]:
    """Translate a dorny/paths-filter (picomatch) glob to an anchored regex.

    Mirrors the picomatch semantics dorny/paths-filter@v4 runs with `dot: true`,
    which Python's ``fnmatch`` does NOT model: ``*`` matches within a single path
    segment (it does not cross ``/``), while ``**`` is a globstar that spans zero
    or more whole segments. Getting this right matters for the ``scripts/**/*.ext``
    patterns — ``fnmatch`` treats ``*`` as crossing ``/`` and has no globstar, so
    it silently mis-classifies top-level ``scripts/foo.py`` / ``scripts/foo.sh``.
    """
    out: list[str] = []
    i, n = 0, len(glob)
    while i < n:
        c = glob[i]
        if c == "*":
            if i + 1 < n and glob[i + 1] == "*":
                # Globstar. `**/` -> zero or more leading segments; a trailing
                # `**` (or any other `**`) -> the rest of the path.
                if i + 2 < n and glob[i + 2] == "/":
                    out.append("(?:.*/)?")
                    i += 3
                else:
                    out.append(".*")
                    i += 2
            else:
                out.append("[^/]*")
                i += 1
        elif c == "?":
            out.append("[^/]")
            i += 1
        else:
            out.append(re.escape(c))
            i += 1
    return re.compile("^" + "".join(out) + "$")


@dataclass(frozen=True)
class PathsFilterSimulator:
    """Simulates dorny/paths-filter evaluation against loaded workflow patterns."""

    has_code_patterns: tuple[str, ...]
    deps_patterns: tuple[str, ...]

    def evaluate(self, changed_files: list[str]) -> tuple[bool, bool]:
        """Simulate dorny/paths-filter evaluation.

        has_code uses predicate-quantifier: 'every' with '**' + negative exclusions.
        A file matches has_code iff:
          - it matches '**' AND
          - it does NOT match any negative exclusion pattern '!pattern'.
        has_code is true if AT LEAST ONE changed file matches has_code.

        deps uses default quantifier 'some'.
        deps is true if ANY changed file matches ANY deps pattern.
        """
        has_code = False
        for f in changed_files:
            matches_every = True
            for pat in self.has_code_patterns:
                if pat.startswith("!"):
                    if _glob_to_regex(pat[1:]).match(f):
                        matches_every = False
                        break
                else:
                    if not _glob_to_regex(pat).match(f):
                        matches_every = False
                        break
            if matches_every:
                has_code = True
                break

        has_deps = False
        for f in changed_files:
            for pat in self.deps_patterns:
                if _glob_to_regex(pat).match(f):
                    has_deps = True
                    break
            if has_deps:
                break

        return has_code, has_deps


@pytest.fixture(scope="module")
def ci_workflow() -> dict:
    """Load and parse ci.yml once for the test module."""
    content = CI_YML_PATH.read_text(encoding="utf-8")
    return yaml.safe_load(content)


@pytest.fixture(scope="module")
def paths_filter(ci_workflow: dict) -> PathsFilterSimulator:
    """Extract has_code and deps patterns from ci.yml into a simulator."""
    changes_steps = ci_workflow["jobs"]["changes"]["steps"]
    has_code_patterns: list[str] = []
    deps_patterns: list[str] = []

    for step in changes_steps:
        uses = step.get("uses", "")
        if "dorny/paths-filter" in uses:
            filters_raw = step.get("with", {}).get("filters", "")
            filters_obj = yaml.safe_load(filters_raw)
            if "has_code" in filters_obj:
                has_code_patterns = filters_obj["has_code"]
            if "deps" in filters_obj:
                deps_patterns = filters_obj["deps"]

    assert has_code_patterns, "Failed to find has_code patterns in ci.yml"
    assert deps_patterns, "Failed to find deps patterns in ci.yml"
    return PathsFilterSimulator(
        has_code_patterns=tuple(has_code_patterns),
        deps_patterns=tuple(deps_patterns),
    )


def test_recent_non_website_prs_bypass_tests(
    paths_filter: PathsFilterSimulator,
) -> None:
    """Regression test against file lists from recent PRs that took forever.

    Each list is trimmed to the files that still exist; every path class the
    original lists exercised is still represented across them.
    """
    recent_prs: dict[str, list[str]] = {
        "PR #2073 (perf: pytest-xdist)": [
            "pytest.ini",
            "scripts/README.md",
            "scripts/check-pytest.sh",
            "scripts/requirements.txt",
            "scripts/tests/test_dev_status.py",
            "scripts/tests/test_pytest_output_policy.py",
        ],
        "PR #2070 tooling subset (without TS unit tests)": [
            ".agents/skills/pinpoint-testing/SKILL.md",
            ".claude/hooks/worktree-create.sh",
            ".claude/settings.json",
            "scripts/tests/test_worktree_create_hook.py",
        ],
        "PR #2055 (fix: hide pytest locals)": [
            "pytest.ini",
            "scripts/README.md",
            "scripts/tests/test_pytest_output_policy.py",
        ],
        "PR #2053 (feat: delegate PR watcher)": [
            "scripts/tests/test_pr_watch.py",
            "scripts/workflow/AGENTS.md",
            "scripts/workflow/pr-watch.py",
        ],
        "PR #2046 (chore: tag bot PRs)": [
            ".github/dependabot.yml",
            ".github/renovate.json",
            ".github/workflows/ownerless-renovate-issues.yaml",
            "AGENTS.md",
        ],
        "PR #2045 (fix: pin worktree bootstrap)": [
            "scripts/README.md",
            "scripts/tests/test_post_checkout_hook.py",
            "scripts/tests/test_worktree_setup.py",
            "scripts/worktree_setup.py",
        ],
    }

    for pr_name, files in recent_prs.items():
        has_code, has_deps = paths_filter.evaluate(files)
        assert not has_code, f"{pr_name} incorrectly flagged as has_code=True: {files}"
        assert not has_deps, f"{pr_name} incorrectly flagged as has_deps=True: {files}"


def test_package_json_prs_trigger_tests(
    paths_filter: PathsFilterSimulator,
) -> None:
    """package.json edits must trigger full CI (PP-9jar).

    Before PP-9jar, `!package.json` in the has_code filter let a package.json-only
    PR skip typecheck/lint/test/build/E2E entirely while ci-gate still went green.
    These are file lists from PRs that used to bypass and now must not, trimmed to
    the files that still exist.
    """
    package_json_prs: dict[str, list[str]] = {
        "PR #2068 (feat: separate check:python)": [
            "AGENTS.md",
            "package.json",
            "scripts/README.md",
            "scripts/tests/test_worktree_reap.py",
        ],
        "PR #2067 (feat: compact E2E output)": [
            "package.json",
        ],
        "PR #2063 (feat: quiet status output)": [
            "package.json",
            "scripts/dev-status.sh",
        ],
        "PR #2060 (feat: quiet validation)": [
            "AGENTS.md",
            "package.json",
            "pytest.ini",
            "scripts/quiet-run.py",
        ],
    }
    for pr_name, files in package_json_prs.items():
        has_code, _ = paths_filter.evaluate(files)
        assert has_code, f"{pr_name} must trigger CI (has_code=True): {files}"


def test_scripts_ts_js_trigger_tests(
    paths_filter: PathsFilterSimulator,
) -> None:
    """TS/JS under scripts/ is real code and must trigger full CI (PP-9jar).

    scripts/migrate-production.ts runs on every Vercel prod build and
    scripts/lib/pg-client.mjs is the PP-d8l8 prod commit-loss file; both are in
    tsconfig.app.json. They must get typecheck/lint/test/build, unlike the
    Python/shell/data files under scripts/ which stay excluded.
    """
    code_files = [
        "scripts/migrate-production.ts",
        "scripts/lib/pg-client.mjs",
        "scripts/lib/drizzle-push-guard.ts",
        "scripts/workflow/pr-screenshots.mjs",
    ]
    for f in code_files:
        has_code, _ = paths_filter.evaluate([f])
        assert has_code, f"scripts code file must trigger CI (has_code=True): {f}"


def test_scripts_non_code_files_bypass_tests(
    paths_filter: PathsFilterSimulator,
) -> None:
    """Python/shell/data files under scripts/ stay excluded (PP-9jar).

    Guards the intentional divergence between picomatch (dorny) and fnmatch:
    top-level scripts/*.py and scripts/*.sh are excluded by scripts/**/*.{py,sh}
    (globstar spans zero segments), which fnmatch would get wrong.
    """
    non_code_files = [
        "scripts/quiet-run.py",  # top-level .py
        "scripts/worktree_setup.py",  # top-level .py
        "scripts/dev-status.sh",  # top-level .sh
        "scripts/check-pytest.sh",  # top-level .sh
        "scripts/workflow/integration-test.sh",  # nested .sh
        "scripts/requirements.txt",  # data
        "scripts/workflow/ui-screenshot-manifest.json",  # data
        "scripts/sql/readonly-role.sql",  # data
        "scripts/tests/test_dev_status.py",  # python test tree
    ]
    for f in non_code_files:
        has_code, _ = paths_filter.evaluate([f])
        assert not has_code, f"scripts non-code file must bypass (has_code=False): {f}"


def test_ts_unit_tests_trigger_ci_tests(
    paths_filter: PathsFilterSimulator,
) -> None:
    """TypeScript/Vitest unit tests under src/test/unit/** must trigger the path-filtered CI jobs."""
    sample_ts_tests = ["src/test/unit/scripts/query-readonly.test.ts"]
    has_code, _ = paths_filter.evaluate(sample_ts_tests)
    assert has_code, (
        "TypeScript unit test changes must trigger CI tests (has_code=True)"
    )


WEBSITE_SAMPLE_FILES = [
    "src/app/(app)/page.tsx",
    "src/app/(app)/m/[id]/page.tsx",
    "src/components/machines/PinballMapLinkField.tsx",
    "src/server/db/schema.ts",
    "src/server/services/issues.ts",
    "src/lib/auth.ts",
    "src/types/index.ts",
    "src/proxy.ts",
    "src/instrumentation.ts",
    "public/logo.svg",
    "content/about.mdx",
    "next.config.ts",
    "postcss.config.mjs",
    "components.json",
    "vercel.json",
    "drizzle/0071_location_stamps.sql",
    "drizzle.config.ts",
    "supabase/config.toml",
    "supabase/migrations/20260824000000_schema.sql",
    "e2e/smoke/auth.spec.ts",
    "e2e/full/issues-crud.spec.ts",
    "playwright.config.ts",
    "src/test/unit/auth-validation.test.ts",
    "vitest.config.ts",
]


@pytest.mark.parametrize("file_path", WEBSITE_SAMPLE_FILES)
def test_website_changes_trigger_tests(
    paths_filter: PathsFilterSimulator, file_path: str
) -> None:
    """Website application code must always trigger CI tests."""
    has_code, _ = paths_filter.evaluate([file_path])
    assert has_code, (
        f"Website file {file_path} was incorrectly skipped (has_code=False)"
    )


CI_CRITICAL_FILES = [
    ".github/workflows/ci.yml",
    ".github/actions/setup-mise/action.yml",
    ".github/actions/setup-supabase/action.yml",
]


@pytest.mark.parametrize("file_path", CI_CRITICAL_FILES)
def test_ci_workflow_and_actions_trigger_tests(
    paths_filter: PathsFilterSimulator, file_path: str
) -> None:
    """Changes to CI workflow or composite actions must trigger full CI."""
    has_code, _ = paths_filter.evaluate([file_path])
    assert has_code, f"CI file {file_path} was incorrectly skipped (has_code=False)"


DEP_FILES = [
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
]


@pytest.mark.parametrize("file_path", DEP_FILES)
def test_dependency_updates_trigger_deps_filter(
    paths_filter: PathsFilterSimulator, file_path: str
) -> None:
    """Lockfile and workspace dependency updates must trigger deps=True."""
    _, has_deps = paths_filter.evaluate([file_path])
    assert has_deps, f"Dependency file {file_path} was not flagged as deps=True"


def test_integration_job_gates_on_code_or_deps(ci_workflow: dict) -> None:
    """Integration (which also runs pnpm audit) gates on code or deps, on every event."""
    integration_if = ci_workflow["jobs"]["test-integration"]["if"]
    assert "needs.changes.outputs.code == 'true'" in integration_if
    assert "needs.changes.outputs.deps == 'true'" in integration_if
    assert "event_name" not in integration_if


def test_docs_only_fast_path_skips_heavy_jobs(ci_workflow: dict) -> None:
    """Docs-only PRs skip static, integration, and E2E while keeping linters + CI Gate."""
    for job_name in ("static", "test-integration", "test-e2e"):
        cond = str(ci_workflow["jobs"][job_name].get("if", ""))
        assert "needs.changes.outputs.code == 'true'" in cond, job_name
        assert "needs.changes.outputs.deps == 'true'" in cond, job_name
    assert "if" not in ci_workflow["jobs"]["linters"], "linters always runs"


def test_ci_retires_redundant_push_main_trigger(ci_workflow: dict) -> None:
    """Merge queue verifies the commit before landing; deploy-gate and nightly test main."""
    triggers = _triggers(ci_workflow)
    assert "push" not in triggers
    assert "pull_request" in triggers
    assert triggers["merge_group"] == {"types": ["checks_requested"]}


def test_pnpm_audit_fails_closed(ci_workflow: dict) -> None:
    """pnpm audit must fail closed on high/critical advisories or registry errors."""
    steps = ci_workflow["jobs"]["test-integration"]["steps"]
    audit_step = next(s for s in steps if "pnpm audit" in s.get("name", ""))
    script = audit_step["run"]
    assert "--audit-level=high" in script
    assert "registry error" not in script
    assert "exit 1" in script


def test_every_e2e_spec_covered_by_coarse_buckets(ci_workflow: dict) -> None:
    """Every *.spec.ts file under e2e/ maps to at least one coarse E2E bucket."""
    import sys

    sys.path.insert(0, str(REPO_ROOT / "scripts" / "workflow"))
    import importlib

    selector = importlib.import_module("e2e-select-specs")
    e2e_root = REPO_ROOT / "e2e"

    # Every bucket in e2e-select-specs.py must have a matching dorny filter in ci.yml.
    buckets_step = next(
        s for s in ci_workflow["jobs"]["changes"]["steps"] if s.get("id") == "buckets"
    )
    filters_obj = yaml.safe_load(buckets_step["with"]["filters"])
    for bucket_name in selector.BUCKET_SPECS:
        assert f"bucket_{bucket_name}" in filters_obj, (
            f"Missing dorny filter bucket_{bucket_name} in ci.yml"
        )

    # Every spec file on disk must appear in at least one bucket, and every
    # bucket entry must point to a real file on disk.
    disk_specs = {
        p.relative_to(e2e_root).as_posix() for p in sorted(e2e_root.rglob("*.spec.ts"))
    }
    mapped_specs: set[str] = set()
    for bucket, specs in selector.BUCKET_SPECS.items():
        for spec in specs:
            assert (e2e_root / spec).is_file(), (
                f"Bucket {bucket!r} references missing spec {spec!r}"
            )
            mapped_specs.add(spec)

    uncovered = sorted(disk_specs - mapped_specs)
    assert not uncovered, f"E2E specs missing from coarse buckets: {uncovered}"


def test_db_bucket_enables_premerge_supavisor_pooler(ci_workflow: dict) -> None:
    """Changes to src/server/db/**, drizzle/**, supabase/**, or lockfile trigger db=true."""
    buckets_step = next(
        s for s in ci_workflow["jobs"]["changes"]["steps"] if s.get("id") == "buckets"
    )
    db_patterns = yaml.safe_load(buckets_step["with"]["filters"])["db"]
    for path in (
        "src/server/db/index.ts",
        "drizzle/0080_test.sql",
        "supabase/config.toml",
        "pnpm-lock.yaml",
    ):
        assert any(_glob_to_regex(pat).match(path) for pat in db_patterns), (
            f"{path} did not match db pooler filter"
        )


def test_front_door_pr_author_and_fork_guard(ci_workflow: dict) -> None:
    """changes gates same-repo PRs on a trusted author before checkout."""
    steps = ci_workflow["jobs"]["changes"]["steps"]
    guard_idx = next(
        i for i, s in enumerate(steps) if s.get("name") == "Guard PR author and fork"
    )
    checkout_idx = next(
        i for i, s in enumerate(steps) if "actions/checkout@" in s.get("uses", "")
    )
    assert guard_idx < checkout_idx, "guard must run BEFORE actions/checkout"

    guard = steps[guard_idx]
    assert guard["if"] == "github.event_name == 'pull_request'"
    env = guard["env"]
    assert env["HEAD_REPO"] == "${{ github.event.pull_request.head.repo.full_name }}"
    assert env["BASE_REPO"] == "${{ github.repository }}"
    assert env["PR_AUTHOR"] == "${{ github.event.pull_request.user.login }}"
    # Never interpolate untrusted PR metadata directly into `run:`.
    assert "${{" not in guard["run"]
    for trusted in (
        "timothyfroehlich",
        "timothyfroehlich-agent",
        "dependabot[bot]",
        "renovate[bot]",
        "claude[bot]",
        "github-actions[bot]",
    ):
        assert trusted in guard["run"]

    # Every downstream job that checks out PR code must wait for `changes`.
    for job_name in ("linters", "static", "test-integration", "test-e2e"):
        needs = ci_workflow["jobs"][job_name].get("needs")
        needs_list = [needs] if isinstance(needs, str) else list(needs or [])
        assert "changes" in needs_list, f"{job_name} must depend on changes guard"


@pytest.mark.parametrize(
    ("head_repo", "author", "passes"),
    [
        ("advacar-dev/PinPoint", "timothyfroehlich", True),
        ("advacar-dev/PinPoint", "TimothyFroehlich", True),
        ("advacar-dev/PinPoint", "timothyfroehlich-agent", True),
        ("advacar-dev/PinPoint", "dependabot[bot]", True),
        ("advacar-dev/PinPoint", "someone-else", False),
        ("advacar-dev/PinPoint", "pinpoint-agent[bot]", False),
        ("Advacar-Dev/pinpoint", "someone-else", False),  # same repo, other case
        ("someone-else/PinPoint", "someone-else", True),
        ("", "someone-else", False),  # deleted fork: head.repo is null
        ("", "timothyfroehlich", False),
    ],
)
def test_front_door_guard_verdicts(
    ci_workflow: dict, head_repo: str, author: str, passes: bool
) -> None:
    """The guard's shell: forks pass; bad same-repo authors and missing heads fail."""
    guard = next(
        s
        for s in ci_workflow["jobs"]["changes"]["steps"]
        if s.get("name") == "Guard PR author and fork"
    )
    result = subprocess.run(
        ["bash", "-c", guard["run"]],
        env={
            "PATH": os.environ["PATH"],
            "HEAD_REPO": head_repo,
            "BASE_REPO": "advacar-dev/PinPoint",
            "PR_AUTHOR": author,
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert (result.returncode == 0) is passes, result.stdout + result.stderr


def test_fork_pull_requests_reach_no_secret_write_token_or_self_hosted_runner(
    ci_workflow: dict,
) -> None:
    """Fork PRs run ci.yml (§2.11), so nothing in it may need more than they get."""
    text = (WORKFLOWS_DIR / "ci.yml").read_text("utf-8")
    assert "secrets." not in text
    assert set(_triggers(ci_workflow)) == {"pull_request", "merge_group"}
    assert ci_workflow["permissions"] == "read-all"
    same_repo = "github.event.pull_request.head.repo.full_name == github.repository"
    for name, job in ci_workflow["jobs"].items():
        assert "permissions" not in job, name
        if job["runs-on"] != "ubuntu-latest":
            assert same_repo in job["runs-on"], name
            assert job["runs-on"].endswith("|| 'ubuntu-latest' }}"), name


def test_claude_review_runs_only_on_ready_same_repository_pull_requests() -> None:
    """Forks, drafts and merge_group runs reach no step that reviews or needs a secret.

    The job itself has no `if`: GitHub does not evaluate a skipped job's name, so a
    skip would report neither the required check nor the draft one.
    """
    workflow = yaml.safe_load((WORKFLOWS_DIR / "claude-review.yaml").read_text("utf-8"))
    review = workflow["jobs"]["review"]
    assert "if" not in review
    assert review["env"]["REVIEW_APPLIES"] == (
        "${{ github.event_name == 'pull_request' && "
        "github.event.pull_request.draft == false && "
        "github.event.pull_request.head.repo.full_name == github.repository }}"
    )
    no_review, *review_steps = review["steps"]
    assert no_review["if"] == "env.REVIEW_APPLIES != 'true'"
    applies = "env.REVIEW_APPLIES == 'true'"
    for step in review_steps:
        condition = step.get("if", "")
        assert condition == applies or condition.startswith(f"{applies} && "), step[
            "name"
        ]
        assert "||" not in condition, step["name"]


def test_claude_review_reports_the_required_check_on_all_but_drafts() -> None:
    """A draft reports under another name, so the required check stays missing there.

    Fork PRs and merge_group runs keep the required name and pass it.
    """
    workflow = yaml.safe_load((WORKFLOWS_DIR / "claude-review.yaml").read_text("utf-8"))
    assert workflow["jobs"]["review"]["name"] == (
        "${{ github.event.pull_request.draft == true && "
        "github.event.pull_request.head.repo.full_name == github.repository && "
        "'Claude Review (skipped on draft)' || 'Claude Review' }}"
    )


def test_mixed_bucketed_and_unbucketed_code_forces_all_e2e(ci_workflow: dict) -> None:
    """A PR mixing a bucketed file with an unbucketed code file must run mode=all."""
    import importlib
    import sys

    sys.path.insert(0, str(REPO_ROOT / "scripts" / "workflow"))
    selector = importlib.import_module("e2e-select-specs")

    # Simulate dorny/paths-filter outputs from ci.yml directly.
    filter_step = next(
        s for s in ci_workflow["jobs"]["changes"]["steps"] if s.get("id") == "filter"
    )
    assert filter_step["with"].get("list-files") == "json"
    buckets_step = next(
        s for s in ci_workflow["jobs"]["changes"]["steps"] if s.get("id") == "buckets"
    )
    has_code_patterns = yaml.safe_load(filter_step["with"]["filters"])["has_code"]
    bucket_filters = yaml.safe_load(buckets_step["with"]["filters"])

    def simulate_plan(files: list[str]) -> tuple[str, list[str]]:
        changed_code: list[str] = []
        for f in files:
            matches = True
            for pat in has_code_patterns:
                if pat.startswith("!"):
                    if _glob_to_regex(pat[1:]).match(f):
                        matches = False
                        break
                elif not _glob_to_regex(pat).match(f):
                    matches = False
                    break
            if matches:
                changed_code.append(f)

        def matched_for(name: str) -> list[str]:
            pats = bucket_filters[name]
            return [f for f in files if any(_glob_to_regex(p).match(f) for p in pats)]

        bucket_files = {
            name: matched_for(f"bucket_{name}") for name in selector.BUCKET_SPECS
        }
        return selector.plan_e2e_mode(
            changed_code_files=changed_code,
            bucket_files=bucket_files,
            changed_specs=matched_for("e2e_specs"),
            sensitive=bool(matched_for("sensitive")),
            deps=bool(matched_for("deps")),
            db=bool(matched_for("db")),
        )

    # Pure single-bucket PR -> subset
    assert simulate_plan(["src/components/issues/Foo.tsx"]) == ("subset", ["issues"])
    # Bucketed code + docs -> subset (docs excluded from has_code_files)
    assert simulate_plan(["src/components/issues/Foo.tsx", "docs/README.md"]) == (
        "subset",
        ["issues"],
    )
    # Mixed bucketed + unbucketed code file -> MUST force all
    assert simulate_plan(["src/components/issues/Foo.tsx", "src/lib/utils.ts"]) == (
        "all",
        [],
    )
    # Pure E2E spec edit -> subset
    assert simulate_plan(["e2e/full/rich-text.spec.ts"]) == ("subset", [])
    # Sensitive file + bucketed file -> all
    assert simulate_plan(["src/components/issues/Foo.tsx", "src/proxy.ts"]) == (
        "all",
        [],
    )

    # Excluding query-budgets keeps smoke/query-budgets.spec.ts out of browser list
    e2e_root = REPO_ROOT / "e2e"
    with_qb = selector.select_specs(["dashboard_site"], [], e2e_root)
    without_qb = selector.select_specs(
        ["dashboard_site"], [], e2e_root, exclude_query_budgets=True
    )
    assert selector.QUERY_BUDGETS_SPEC in with_qb
    assert selector.QUERY_BUDGETS_SPEC not in without_qb


def test_shared_next_artifact_survives_rerun_failed_jobs(ci_workflow: dict) -> None:
    """Shared .next artifact names omit run_attempt and set overwrite: true."""
    nightly = yaml.safe_load((WORKFLOWS_DIR / "nightly.yml").read_text("utf-8"))

    ci_upload = next(
        s
        for s in ci_workflow["jobs"]["static"]["steps"]
        if "actions/upload-artifact@" in s.get("uses", "")
    )
    ci_download = next(
        s
        for s in ci_workflow["jobs"]["test-e2e"]["steps"]
        if "actions/download-artifact@" in s.get("uses", "")
    )
    assert ci_upload["with"]["name"] == "next-build-${{ github.run_id }}"
    assert ci_upload["with"].get("overwrite") is True
    assert ci_download["with"]["name"] == "next-build-${{ github.run_id }}"

    n_upload = next(
        s
        for s in nightly["jobs"]["build"]["steps"]
        if "actions/upload-artifact@" in s.get("uses", "")
    )
    n_download = next(
        s
        for s in nightly["jobs"]["e2e"]["steps"]
        if "actions/download-artifact@" in s.get("uses", "")
    )
    assert n_upload["with"]["name"] == "next-build-nightly-${{ github.run_id }}"
    assert n_upload["with"].get("overwrite") is True
    assert n_download["with"]["name"] == "next-build-nightly-${{ github.run_id }}"


def test_nightly_wires_mobile_safari_digest_summary() -> None:
    """Nightly uploads non-gating Safari failures and queues a digest alert."""
    nightly = yaml.safe_load((WORKFLOWS_DIR / "nightly.yml").read_text("utf-8"))
    e2e_steps = nightly["jobs"]["e2e"]["steps"]
    assert any(
        "mobile-safari-failures-shard-" in str(s.get("with", {}).get("name", ""))
        for s in e2e_steps
    )
    notify = nightly["jobs"]["notify-summary"]
    download = next(
        s for s in notify["steps"] if "actions/download-artifact@" in s.get("uses", "")
    )
    assert download["with"]["pattern"] == "mobile-safari-failures-shard-*"
    alert_step = next(
        s for s in notify["steps"] if "digest alerts" in s.get("name", "")
    )
    assert "nightly-mobile-safari" in alert_step["run"]
    assert 'severity: "digest"' in alert_step["run"]


def test_mixed_changes_trigger_tests(paths_filter: PathsFilterSimulator) -> None:
    """A PR mixing non-code files with a website file must trigger tests."""
    mixed_files = [
        "docs/README.md",
        "scripts/tests/test_dev_status.py",
        "pytest.ini",
        "src/app/(app)/page.tsx",
    ]

    has_code, _ = paths_filter.evaluate(mixed_files)
    assert has_code, "Mixed PR containing website code was not flagged as has_code=True"


WORKFLOWS_DIR = REPO_ROOT / ".github" / "workflows"


def _triggers(workflow: dict) -> dict:
    # PyYAML (YAML 1.1) reads the bare key `on` as the boolean True.
    return workflow.get("on", workflow.get(True)) or {}


@pytest.mark.parametrize("workflow_file", ["ci.yml", "claude-review.yaml"])
def test_required_check_workflows_run_on_the_merge_queue(workflow_file: str) -> None:
    """Every workflow behind a required check reports on merge_group events.

    The ruleset requires CI Gate, Claude Review and pinpoint-gate (posted by
    the pinpoint-gate GitHub App) on the merge queue's commit as well as on
    the PR head. A workflow without the trigger never reports there, and the
    queue waits until its timeout drops the PR.
    """
    workflow = yaml.safe_load((WORKFLOWS_DIR / workflow_file).read_text("utf-8"))
    merge_group = _triggers(workflow).get("merge_group")
    assert merge_group == {"types": ["checks_requested"]}, (
        f"{workflow_file} must trigger on merge_group checks_requested"
    )


def test_every_pr_job_also_runs_in_the_merge_queue(ci_workflow: dict) -> None:
    """A job gated to pull_request events must be allowed on merge_group too.

    CI Gate passes a skipped job. A job whose `if` admits pull_request but not
    merge_group would skip on the queue's commit and the queue would merge
    untested combinations as green.
    """
    for name, job in ci_workflow["jobs"].items():
        condition = str(job.get("if", ""))
        if "'pull_request'" in condition:
            assert "'merge_group'" in condition, (
                f"job {name} runs on pull_request but skips merge_group"
            )


def test_e2e_jobs_run_in_the_merge_queue(ci_workflow: dict) -> None:
    """Unified PR E2E is named explicitly, so a rename cannot hide a skip."""
    condition = str(ci_workflow["jobs"]["test-e2e"]["if"])
    assert "github.event_name == 'merge_group'" in condition
