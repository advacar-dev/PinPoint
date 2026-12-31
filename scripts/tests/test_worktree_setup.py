"""Unit tests for worktree_setup.py: dev ports, launch.json and dependency install."""

import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

# Add scripts directory to path
sys.path.insert(0, str(Path(__file__).parent.parent))

import worktree_setup
from worktree_setup import (
    DEFAULT_INSTALL_TIMEOUT,
    DEV_PORT_FILE,
    EXIT_READY,
    FAILURE_CLASS_INSTALL,
    FAILURE_CLASS_MISSING_TOOL,
    FAILURE_CLASS_TIMEOUT,
    FAILURE_CLASS_TOOLCHAIN_CONFIG,
    MAX_INSTALL_TIMEOUT,
    BootstrapToolchain,
    BootstrapToolPins,
    RuntimeDiagnostics,
    RuntimeInfo,
    collect_runtime_diagnostics,
    dev_port,
    generate_launch_json,
    install_dependencies,
    main,
    parse_env_text,
    read_bootstrap_tool_versions,
    resolve_brainstorm_server_path,
    resolve_install_timeout,
    resolve_preinstalled_toolchain,
)

# Testing philosophy for worktree setup
# ────────────────────────────────────────────────────────────────────────────
# Worktree setup is infrastructure code: it runs once per worktree, fails
# benignly (launch.json not generated → fixable manually), and any error surfaces
# immediately on the next branch switch. We primarily test by running it.
#
# Keep unit tests minimal. Focus on logic that's hard to verify by usage —
# parsing env files and port allocation.
# Don't add unit tests for git/subprocess interactions; those tests test mocks
# more than real behavior, and the integration path (run the post-checkout
# hook in a real worktree) is faster and more accurate.


def test_parse_env_text_reads_values_and_skips_the_rest() -> None:
    text = "# NOTE=no\n\nexport A = 1\nURL=postgres://h/db?a=b\nEMPTY=\nnot a line\n"
    assert parse_env_text(text) == {
        "A": "1",
        "URL": "postgres://h/db?a=b",
        "EMPTY": "",
    }


class TestDevPort:
    """Real repositories: the port lives in the worktree's private Git directory."""

    @pytest.fixture
    def repo(self, tmp_path: Path) -> Path:
        repo = tmp_path / "repo"
        repo.mkdir()
        self._git(repo, "init", "-q", "-b", "main")
        self._git(
            repo,
            *("-c", "user.name=T", "-c", "user.email=t@example.invalid"),
            *("-c", "commit.gpgsign=false"),
            *("commit", "-q", "--allow-empty", "-m", "x"),
        )
        return repo

    def _git(self, cwd: Path, *args: str) -> None:
        subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True)

    def _worktree(self, repo: Path, name: str) -> Path:
        path = repo.parent / name
        self._git(repo, "worktree", "add", "-q", "-b", name, str(path))
        return path

    def test_worktrees_get_distinct_ports_and_keep_them(self, repo: Path) -> None:
        first, second = self._worktree(repo, "a"), self._worktree(repo, "b")

        assert (dev_port(first), dev_port(second)) == (3010, 3020)

        self._git(first, "checkout", "-q", "-b", "renamed")
        assert (dev_port(first), dev_port(second)) == (3010, 3020)

    def test_a_removed_worktrees_port_is_reused(self, repo: Path) -> None:
        first, second = self._worktree(repo, "a"), self._worktree(repo, "b")
        dev_port(first), dev_port(second)

        self._git(repo, "worktree", "remove", "--force", str(first))

        assert dev_port(self._worktree(repo, "c")) == 3010

    def test_a_port_from_an_older_env_file_is_kept(self, repo: Path) -> None:
        """Both for the worktree itself and for one that has not been set up
        again since: the newcomer must not take a port that is in use."""
        old, new = self._worktree(repo, "a"), self._worktree(repo, "b")
        (old / ".env.local").write_text("PORT=3010\n")

        assert dev_port(new) == 3020
        assert dev_port(old) == 3010

    def test_a_copied_env_file_does_not_share_its_port(self, repo: Path) -> None:
        first, second = self._worktree(repo, "a"), self._worktree(repo, "b")
        dev_port(first)
        (second / ".env.local").write_text("PORT=3010\n")

        assert dev_port(second) == 3020

    def test_the_main_checkout_uses_its_own_env_file_or_3000(self, repo: Path) -> None:
        assert dev_port(repo) == 3000
        (repo / ".env.local").write_text('PORT="3456"\n')
        assert dev_port(repo) == 3456
        assert not (repo / ".git" / DEV_PORT_FILE).exists()

    def test_running_out_of_ports_is_an_error(
        self, repo: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(worktree_setup, "WORKTREE_DEV_PORTS", range(3010, 3020, 10))
        dev_port(self._worktree(repo, "a"))
        with pytest.raises(RuntimeError, match="no free dev-server port"):
            dev_port(self._worktree(repo, "b"))


class TestResolveBrainstormServerPath:
    """Test resolve_brainstorm_server_path() version selection logic."""

    def _make_version_dir(self, plugin_root: Path, version: str) -> None:
        """Create the directory tree for a given plugin version."""
        script = (
            plugin_root
            / version
            / "skills"
            / "brainstorming"
            / "scripts"
            / "start-server.sh"
        )
        script.parent.mkdir(parents=True, exist_ok=True)
        script.write_text("#!/bin/bash\n")

    def test_selects_highest_numeric_version(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        plugin_root = tmp_path / "superpowers"
        for version in ["1.0.0", "2.0.0", "1.10.0"]:
            self._make_version_dir(plugin_root, version)

        monkeypatch.setattr("worktree_setup.Path.home", lambda: tmp_path / "home")
        # Patch the glob call by monkeypatching the plugin_root construction.
        # Instead, import the function and patch via a fake home directory.
        # We rebuild the expected plugin_root path structure.
        home = tmp_path / "home"
        real_plugin_root = (
            home
            / ".claude"
            / "plugins"
            / "cache"
            / "claude-plugins-official"
            / "superpowers"
        )
        for version in ["1.0.0", "2.0.0", "1.10.0"]:
            script = (
                real_plugin_root
                / version
                / "skills"
                / "brainstorming"
                / "scripts"
                / "start-server.sh"
            )
            script.parent.mkdir(parents=True, exist_ok=True)
            script.write_text("#!/bin/bash\n")

        result = resolve_brainstorm_server_path()

        assert result is not None
        # 2.0.0 > 1.10.0 > 1.0.0 numerically
        assert "/2.0.0/" in result

    def test_numeric_beats_non_numeric_segment(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        home = tmp_path / "home"
        real_plugin_root = (
            home
            / ".claude"
            / "plugins"
            / "cache"
            / "claude-plugins-official"
            / "superpowers"
        )
        # "1.0.0" has all-numeric segments; "1.0.0-beta" has a non-numeric part
        for version in ["1.0.0", "1.0.0-beta"]:
            script = (
                real_plugin_root
                / version
                / "skills"
                / "brainstorming"
                / "scripts"
                / "start-server.sh"
            )
            script.parent.mkdir(parents=True, exist_ok=True)
            script.write_text("#!/bin/bash\n")

        monkeypatch.setattr("worktree_setup.Path.home", lambda: home)

        result = resolve_brainstorm_server_path()

        assert result is not None
        # Non-numeric segment sorts as -1, so "1.0.0-beta" < "1.0.0"
        assert "/1.0.0/" in result
        assert "beta" not in result

    def test_returns_none_when_no_install(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        home = tmp_path / "home"
        monkeypatch.setattr("worktree_setup.Path.home", lambda: home)

        result = resolve_brainstorm_server_path()

        assert result is None


class TestGenerateLaunchJson:
    """Test .claude/launch.json generation with optional brainstorm entry."""

    def _read_launch(self, worktree_path: Path) -> dict[str, object]:
        return json.loads((worktree_path / ".claude" / "launch.json").read_text())

    def test_includes_brainstorm_when_resolver_returns_path(
        self,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        resolved = "/fake/plugins/superpowers/9.9.9/skills/brainstorming/scripts/start-server.sh"
        monkeypatch.setattr(
            "worktree_setup.resolve_brainstorm_server_path", lambda: resolved
        )

        generate_launch_json(tmp_path, 3070)
        data = self._read_launch(tmp_path)

        configs = data["configurations"]
        assert isinstance(configs, list)
        names = [c["name"] for c in configs]
        assert names == ["next-dev", "next-lite", "brainstorm"]

        next_dev = next(c for c in configs if c["name"] == "next-dev")
        assert next_dev["runtimeExecutable"] == "mise"
        assert next_dev["runtimeArgs"] == [
            "exec",
            "--",
            "pnpm",
            "run",
            "dev",
        ]
        assert next_dev["port"] == 3070

        next_lite = next(c for c in configs if c["name"] == "next-lite")
        # 3070 + 1000, and the server must be told the port the config names
        assert next_lite["port"] == 4070
        assert next_lite["runtimeArgs"][-2:] == ["--port", "4070"]

        brainstorm = next(c for c in configs if c["name"] == "brainstorm")
        # 3070 → 49007
        assert brainstorm["port"] == 49007
        assert brainstorm["runtimeExecutable"] == "bash"

        runtime_args = brainstorm["runtimeArgs"]
        assert runtime_args[0] == "-c"
        assert resolved in runtime_args[1]
        assert "BRAINSTORM_PORT=49007" in runtime_args[1]
        assert '--project-dir "$PWD"' in runtime_args[1]
        assert "--foreground" in runtime_args[1]

    def test_omits_brainstorm_when_resolver_returns_none(
        self,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        monkeypatch.setattr(
            "worktree_setup.resolve_brainstorm_server_path", lambda: None
        )

        generate_launch_json(tmp_path, 3070)
        data = self._read_launch(tmp_path)

        configs = data["configurations"]
        assert isinstance(configs, list)
        names = [c["name"] for c in configs]
        assert names == ["next-dev", "next-lite"]
        assert all(c["name"] != "brainstorm" for c in configs)


class TestRuntimeDiagnostics:
    """Test runtime path and version diagnostics collection."""

    def test_collect_returns_all_runtimes(self) -> None:
        diag = collect_runtime_diagnostics()
        assert isinstance(diag.python, RuntimeInfo)
        assert diag.python.path is not None
        assert diag.python.version is not None
        assert isinstance(diag.node, RuntimeInfo)
        assert isinstance(diag.pnpm, RuntimeInfo)
        assert isinstance(diag.git, RuntimeInfo)

    def test_format_summary_with_all_runtimes(self) -> None:
        diag = RuntimeDiagnostics(
            python=RuntimeInfo(path="/usr/bin/python3", version="3.14.0"),
            node=RuntimeInfo(path="/usr/local/bin/node", version="v24.0.0"),
            pnpm=RuntimeInfo(path="/usr/local/bin/pnpm", version="10.0.0"),
            git=RuntimeInfo(path="/usr/bin/git", version="2.48.0"),
        )
        summary = diag.format_summary()
        assert "python=/usr/bin/python3 (3.14.0)" in summary
        assert "node=/usr/local/bin/node (v24.0.0)" in summary
        assert "pnpm=/usr/local/bin/pnpm (10.0.0)" in summary
        assert "git=/usr/bin/git (2.48.0)" in summary

    def test_format_summary_with_missing_tool(self) -> None:
        diag = RuntimeDiagnostics(
            python=RuntimeInfo(path="/usr/bin/python3", version="3.14.0"),
            node=RuntimeInfo(path=None, version=None),
            pnpm=RuntimeInfo(path=None, version=None),
            git=RuntimeInfo(path="/usr/bin/git", version="2.48.0"),
        )
        summary = diag.format_summary()
        assert "node=<not found>" in summary
        assert "pnpm=<not found>" in summary


class TestBootstrapToolVersions:
    """Test the narrow branch-controlled inputs accepted by bootstrap."""

    def _write_contract(self, root: Path, package_manager: str) -> None:
        (root / "mise.toml").write_text('[tools]\nnode = "24.19.0"\n')
        (root / "package.json").write_text(
            json.dumps({"packageManager": package_manager}) + "\n"
        )

    def test_reads_exact_node_and_integrity_qualified_pnpm(
        self, tmp_path: Path
    ) -> None:
        self._write_contract(
            tmp_path,
            "pnpm@11.17.0+sha512." + "a" * 128,
        )

        assert read_bootstrap_tool_versions(tmp_path) == BootstrapToolPins(
            node_version="24.19.0",
            pnpm_version="11.17.0",
            pnpm_integrity="a" * 128,
        )

    @pytest.mark.parametrize(
        "package_manager",
        [
            "pnpm@11.17.0",
            "pnpm@11.17+sha512." + "a" * 128,
            "pnpm@11.17.0+sha512." + "a" * 127,
            "npm@11.17.0+sha512." + "a" * 128,
        ],
    )
    def test_rejects_non_exact_or_unqualified_pnpm(
        self, tmp_path: Path, package_manager: str
    ) -> None:
        self._write_contract(tmp_path, package_manager)

        with pytest.raises(ValueError, match="exact pnpm"):
            read_bootstrap_tool_versions(tmp_path)

    def test_resolution_reports_invalid_contract_without_running_mise(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        self._write_contract(tmp_path, "pnpm@11.17.0")
        monkeypatch.setattr(
            "worktree_setup.shutil.which",
            lambda tool: pytest.fail(
                f"must not resolve {tool} for an invalid contract"
            ),
        )

        toolchain, failure_class, detail = resolve_preinstalled_toolchain(
            tmp_path, tmp_path
        )

        assert toolchain is None
        assert failure_class == FAILURE_CLASS_TOOLCHAIN_CONFIG
        assert "exact pnpm" in (detail or "")

    def test_resolution_rejects_invalid_trusted_main_before_running_mise(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        trusted_root = tmp_path / "trusted-main"
        branch_root = tmp_path / "branch"
        trusted_root.mkdir()
        branch_root.mkdir()
        self._write_contract(branch_root, "pnpm@11.17.0+sha512." + "a" * 128)
        (trusted_root / "mise.toml").write_text("not valid toml =")
        (trusted_root / "package.json").write_text("{}\n")
        monkeypatch.setattr(
            "worktree_setup.shutil.which",
            lambda tool: pytest.fail(
                f"must not resolve {tool} for an invalid trusted contract"
            ),
        )

        toolchain, failure_class, detail = resolve_preinstalled_toolchain(
            branch_root, trusted_root
        )

        assert toolchain is None
        assert failure_class == FAILURE_CLASS_TOOLCHAIN_CONFIG
        assert "trusted main worktree toolchain contract is invalid" in (detail or "")

    @pytest.mark.parametrize(
        ("node_version", "package_manager"),
        [
            ("24.20.0", "pnpm@11.17.0+sha512." + "a" * 128),
            ("24.19.0", "pnpm@11.18.0+sha512." + "a" * 128),
            ("24.19.0", "pnpm@11.17.0+sha512." + "b" * 128),
        ],
    )
    def test_resolution_rejects_pins_not_authorized_by_trusted_main(
        self,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
        node_version: str,
        package_manager: str,
    ) -> None:
        trusted_root = tmp_path / "trusted-main"
        branch_root = tmp_path / "branch"
        trusted_root.mkdir()
        branch_root.mkdir()
        self._write_contract(trusted_root, "pnpm@11.17.0+sha512." + "a" * 128)
        (branch_root / "mise.toml").write_text(f'[tools]\nnode = "{node_version}"\n')
        (branch_root / "package.json").write_text(
            json.dumps({"packageManager": package_manager}) + "\n"
        )
        monkeypatch.setattr(
            "worktree_setup.shutil.which",
            lambda tool: pytest.fail(f"must not resolve {tool} for untrusted pins"),
        )

        toolchain, failure_class, detail = resolve_preinstalled_toolchain(
            branch_root, trusted_root
        )

        assert toolchain is None
        assert failure_class == FAILURE_CLASS_TOOLCHAIN_CONFIG
        assert "trusted main worktree" in (detail or "")


class TestInstallDependencies:
    """Test dependency installation logic."""

    @pytest.fixture
    def toolchain(self, tmp_path: Path) -> BootstrapToolchain:
        return BootstrapToolchain(
            node_path=tmp_path / "mise" / "node" / "bin" / "node",
            node_version="24.19.0",
            pnpm_path=tmp_path / "mise" / "pnpm" / "bin" / "pnpm",
            pnpm_version="11.17.0",
        )

    def test_existing_node_modules_is_ready_immediately(
        self, tmp_path: Path, toolchain: BootstrapToolchain
    ) -> None:
        nm = tmp_path / "node_modules"
        nm.mkdir()
        (nm / ".modules.yaml").touch()
        is_ready, failure_class, detail = install_dependencies(tmp_path, toolchain)
        assert is_ready is True
        assert failure_class is None
        assert detail is None

    def test_partial_node_modules_runs_install(
        self,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
        toolchain: BootstrapToolchain,
    ) -> None:
        import subprocess

        # node_modules exists without .modules.yaml (interrupted install)
        (tmp_path / "node_modules").mkdir()
        mock_res = subprocess.CompletedProcess(
            args=["pnpm", "install"], returncode=0, stdout="Done", stderr=""
        )
        monkeypatch.setattr(
            "worktree_setup.subprocess.run", lambda *args, **kwargs: mock_res
        )

        is_ready, failure_class, detail = install_dependencies(tmp_path, toolchain)
        assert is_ready is True
        assert failure_class is None

    def test_missing_mise_returns_missing_tool_failure(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        (tmp_path / "mise.toml").write_text('[tools]\nnode = "24.19.0"\n')
        (tmp_path / "package.json").write_text(
            '{"packageManager":"pnpm@11.17.0+sha512.' + "a" * 128 + '"}\n'
        )
        monkeypatch.setattr(
            "worktree_setup.shutil.which",
            lambda tool: None if tool == "mise" else f"/bin/{tool}",
        )
        toolchain, failure_class, detail = resolve_preinstalled_toolchain(
            tmp_path, tmp_path
        )
        assert toolchain is None
        assert failure_class == FAILURE_CLASS_MISSING_TOOL
        assert "mise executable not found in PATH" in (detail or "")

    def test_successful_pnpm_install_returns_ready(
        self,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
        toolchain: BootstrapToolchain,
    ) -> None:
        import subprocess

        mock_res = subprocess.CompletedProcess(
            args=["pnpm", "install"], returncode=0, stdout="Done", stderr=""
        )
        monkeypatch.setattr(
            "worktree_setup.subprocess.run", lambda *args, **kwargs: mock_res
        )

        is_ready, failure_class, detail = install_dependencies(tmp_path, toolchain)
        assert is_ready is True
        assert failure_class is None
        assert detail is None

    def test_nonzero_install_returns_install_failure(
        self,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
        toolchain: BootstrapToolchain,
    ) -> None:
        import subprocess

        mock_res = subprocess.CompletedProcess(
            args=["pnpm", "install"],
            returncode=1,
            stdout="",
            stderr="ERR_PNPM_LOCKFILE_MISSING: lockfile is missing\n",
        )
        monkeypatch.setattr(
            "worktree_setup.subprocess.run", lambda *args, **kwargs: mock_res
        )

        is_ready, failure_class, detail = install_dependencies(tmp_path, toolchain)
        assert is_ready is False
        assert failure_class == FAILURE_CLASS_INSTALL
        assert "pnpm install failed (exit 1)" in (detail or "")

    def test_timeout_returns_timeout_failure(
        self,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
        toolchain: BootstrapToolchain,
    ) -> None:
        import subprocess

        def _mock_run(*args, **kwargs):
            raise subprocess.TimeoutExpired(cmd=["pnpm", "install"], timeout=10)

        monkeypatch.setattr("worktree_setup.subprocess.run", _mock_run)

        is_ready, failure_class, detail = install_dependencies(
            tmp_path, toolchain, timeout=10
        )
        assert is_ready is False
        assert failure_class == FAILURE_CLASS_TIMEOUT
        assert "timed out after 10s" in (detail or "")

    def test_resolve_install_timeout_uses_env_and_caps(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setenv("PINPOINT_WORKTREE_INSTALL_TIMEOUT", "45")
        assert resolve_install_timeout() == 45

        # Capped at MAX_INSTALL_TIMEOUT
        monkeypatch.setenv("PINPOINT_WORKTREE_INSTALL_TIMEOUT", "300")
        assert resolve_install_timeout() == MAX_INSTALL_TIMEOUT

        monkeypatch.delenv("PINPOINT_WORKTREE_INSTALL_TIMEOUT", raising=False)
        assert resolve_install_timeout() == DEFAULT_INSTALL_TIMEOUT


class TestWorktreeSetupMainReadiness:
    """Test full worktree setup execution and exit codes."""

    @pytest.fixture(autouse=True)
    def _setup_env(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        self.main_wt = tmp_path / "main_wt"
        self.main_wt.mkdir()
        self.linked_wt = tmp_path / "linked_wt"
        self.linked_wt.mkdir()
        monkeypatch.setattr("worktree_setup.get_main_worktree", lambda: self.main_wt)
        monkeypatch.setattr("worktree_setup.dev_port", lambda _path: 3010)
        monkeypatch.setattr("worktree_setup.Path.cwd", lambda: self.linked_wt)

    def test_main_worktree_noop_returns_ready(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr("worktree_setup.Path.cwd", lambda: self.main_wt)
        assert main() == EXIT_READY

    def test_linked_worktree_ready_when_deps_exist(
        self, capsys: pytest.CaptureFixture
    ) -> None:
        nm = self.linked_wt / "node_modules"
        nm.mkdir()
        (nm / ".modules.yaml").touch()
        code = main()
        assert code == EXIT_READY
        captured = capsys.readouterr()
        assert "status=ready" in captured.err
        assert "runtimes:" in captured.err
        assert (self.linked_wt / ".claude/launch.json").exists()
        # The Supabase stack is created on demand, and .env.local with it.
        assert not (self.linked_wt / ".env.local").exists()

    def test_install_failure_warns_but_keeps_the_worktree(
        self, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture
    ) -> None:
        toolchain = BootstrapToolchain(
            node_path=Path("/mise/node/bin/node"),
            node_version="24.19.0",
            pnpm_path=Path("/mise/pnpm/bin/pnpm"),
            pnpm_version="11.17.0",
        )
        monkeypatch.setattr(
            "worktree_setup.resolve_preinstalled_toolchain",
            lambda path, trusted_path: (toolchain, None, None),
        )
        monkeypatch.setattr(
            "worktree_setup.install_dependencies",
            lambda path, toolchain, timeout=None: (
                False,
                FAILURE_CLASS_MISSING_TOOL,
                "pnpm not found",
            ),
        )
        code = main()
        # Exit 0: a failing post-checkout hook makes WorktreeCreate delete the
        # worktree, so a failed install only warns.
        assert code == EXIT_READY
        captured = capsys.readouterr()
        assert "status=ready" in captured.err
        assert "WARNING dependencies not installed" in captured.err
        assert "failure_class=missing-tool" in captured.err
        assert "pnpm install --frozen-lockfile" in captured.err
        assert (self.linked_wt / ".claude/launch.json").exists()

    def test_failed_toolchain_resolution_never_probes_path_node_or_pnpm(
        self, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture
    ) -> None:
        monkeypatch.setattr(
            "worktree_setup.resolve_preinstalled_toolchain",
            lambda path, trusted_path: (
                None,
                FAILURE_CLASS_MISSING_TOOL,
                "preinstalled pnpm is missing",
            ),
        )
        original_which = shutil.which

        def guarded_which(tool: str) -> str | None:
            if tool in {"node", "pnpm"}:
                pytest.fail(f"must not probe {tool} through PATH")
            return original_which(tool)

        monkeypatch.setattr("worktree_setup.shutil.which", guarded_which)

        code = main()

        assert code == EXIT_READY
        captured = capsys.readouterr()
        assert "WARNING dependencies not installed" in captured.err
        assert "node=<not found>" in captured.err
        assert "pnpm=<not found>" in captured.err
        assert "failure_class=missing-tool" in captured.err


if __name__ == "__main__":
    pytest.main([__file__, "-v"])
