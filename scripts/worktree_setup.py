#!/usr/bin/env python3
"""
Worktree setup — run by .husky/post-checkout on every branch checkout in a
linked worktree. Installs the locked dependencies and writes
.claude/launch.json with the worktree's own dev-server port. It creates no
Supabase stack and no .env.local: `pnpm supabase:start` does that when the full
stack is first needed (scripts/supabase_stack.py).

Takes no arguments and operates on $PWD. Also holds the Git, port and dotenv
helpers the other worktree scripts share.
"""

from __future__ import annotations

import fcntl
import json
import os
import platform
import re
import shlex
import shutil
import subprocess
import sys
import tomllib
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

# =============================================================================
# Constants
# =============================================================================

# Failure classes for dependency setup
FAILURE_CLASS_MISSING_TOOL = "missing-tool"
FAILURE_CLASS_TIMEOUT = "timeout"
FAILURE_CLASS_INSTALL = "install"
FAILURE_CLASS_TOOLCHAIN_CONFIG = "toolchain-config"

# Exit codes for worktree_setup.py
EXIT_READY = 0

#: The main checkout's port, and a plain clone's.
MAIN_DEV_PORT = 3000
#: Linked worktrees get 3010, 3020, ... 3990. The other local servers' ports are
#: derived from it, so they are just as stable.
WORKTREE_DEV_PORTS = range(3010, 4000, 10)
LITE_PORT_OFFSET = 1000
BASE_PORT_BRAINSTORM = 49000
#: Kept in the worktree's private Git directory, so it goes away with it.
DEV_PORT_FILE = "pinpoint-dev-port"


# =============================================================================
# Dev-server port
# =============================================================================


def _git_path(worktree: Path, flag: str) -> Path:
    result = subprocess.run(
        ["git", "-C", str(worktree), "rev-parse", "--path-format=absolute", flag],
        capture_output=True,
        text=True,
        check=True,
    )
    return Path(result.stdout.strip())


def parse_env_text(text: str) -> dict[str, str]:
    """{key: value} from dotenv text. Values are as written, quotes included."""
    values: dict[str, str] = {}
    for line in text.splitlines():
        match = re.match(r"\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)", line)
        if match:
            values[match.group(1)] = match.group(2).strip()
    return values


def _port_or_none(text: str) -> int | None:
    text = text.strip().strip("\"'")
    return int(text) if text.isdecimal() else None


def _env_file_port(checkout: Path) -> int | None:
    try:
        text = (checkout / ".env.local").read_text()
    except (OSError, UnicodeDecodeError):
        return None
    return _port_or_none(parse_env_text(text).get("PORT", ""))


def _recorded_port(git_dir: Path) -> int | None:
    try:
        return _port_or_none((git_dir / DEV_PORT_FILE).read_text())
    except (OSError, UnicodeDecodeError):
        return None


def _ports_of_other_worktrees(common_dir: Path, git_dir: Path) -> set[int]:
    """Ports the repository's other linked worktrees use. One that has not
    recorded a port yet (set up by an older version) is read from .env.local."""
    ports: set[int] = set()
    for other in (common_dir / "worktrees").glob("*"):
        if other.resolve() == git_dir.resolve():
            continue
        port = _recorded_port(other)
        if port is None:
            try:
                checkout = Path((other / "gitdir").read_text().strip()).parent
            except (OSError, UnicodeDecodeError):
                continue
            port = _env_file_port(checkout)
        if port is not None:
            ports.add(port)
    return ports


def dev_port(worktree: Path) -> int:
    """The checkout's Next.js port: chosen on first use, then kept.

    The main checkout and plain clones use .env.local's PORT, or 3000. A linked
    worktree that already has a PORT nobody else uses keeps it.
    """
    git_dir = _git_path(worktree, "--git-dir")
    common_dir = _git_path(worktree, "--git-common-dir")
    if git_dir.resolve() == common_dir.resolve():
        return _env_file_port(worktree) or MAIN_DEV_PORT

    with open(common_dir / f"{DEV_PORT_FILE}.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)  # released when the file closes
        recorded = _recorded_port(git_dir)
        if recorded is not None:
            return recorded
        taken = _ports_of_other_worktrees(common_dir, git_dir)
        current = _env_file_port(worktree)
        candidates = [*WORKTREE_DEV_PORTS]
        if current in WORKTREE_DEV_PORTS:
            candidates.insert(0, current)
        port = next((c for c in candidates if c not in taken), None)
        if port is None:
            raise RuntimeError("no free dev-server port: remove finished worktrees")
        (git_dir / DEV_PORT_FILE).write_text(f"{port}\n")
        return port


# =============================================================================
# .claude/launch.json
# =============================================================================


def resolve_brainstorm_server_path() -> str | None:
    """Find the highest-version superpowers brainstorming start-server.sh.

    Returns the absolute path of the start-server.sh script under the highest
    installed version directory of the superpowers plugin using dotted numeric
    comparison, with non-numeric segments sorting lower, or None if no install
    is found (e.g., the plugin isn't installed yet — this is fine).
    """
    plugin_root = (
        Path.home()
        / ".claude"
        / "plugins"
        / "cache"
        / "claude-plugins-official"
        / "superpowers"
    )
    matches = list(plugin_root.glob("*/skills/brainstorming/scripts/start-server.sh"))
    if not matches:
        return None

    def _version_key(path: Path) -> tuple[int, ...]:
        # Path layout: .../superpowers/<version>/skills/brainstorming/scripts/start-server.sh
        # The version segment is 4 levels above start-server.sh.
        version_segment = path.parents[3].name
        parts: list[int] = []
        for piece in version_segment.split("."):
            try:
                parts.append(int(piece))
            except ValueError:
                # Non-numeric segments sort lowest so stable releases beat them.
                parts.append(-1)
        return tuple(parts)

    best = max(matches, key=_version_key)
    return str(best.resolve())


def generate_launch_json(worktree_path: Path, port: int) -> None:
    """Generate .claude/launch.json with the worktree's Next.js + brainstorm ports."""
    claude_dir = worktree_path / ".claude"
    claude_dir.mkdir(exist_ok=True)
    launch_path = claude_dir / "launch.json"

    configurations: list[dict[str, object]] = [
        {
            "name": "next-dev",
            "runtimeExecutable": "mise",
            "runtimeArgs": ["exec", "--", "pnpm", "run", "dev"],
            "port": port,
        },
        # The site without Supabase or Docker (scripts/dev-lite/).
        {
            "name": "next-lite",
            "runtimeExecutable": "mise",
            "runtimeArgs": [
                "exec",
                "--",
                "pnpm",
                "run",
                "dev:lite",
                "--port",
                str(port + LITE_PORT_OFFSET),
            ],
            "port": port + LITE_PORT_OFFSET,
        },
    ]

    brainstorm_path = resolve_brainstorm_server_path()
    brainstorm_port = BASE_PORT_BRAINSTORM + (port - MAIN_DEV_PORT) // 10
    if brainstorm_path is not None:
        configurations.append(
            {
                "name": "brainstorm",
                "runtimeExecutable": "bash",
                "runtimeArgs": [
                    "-c",
                    (
                        f"BRAINSTORM_PORT={brainstorm_port} "
                        f'{shlex.quote(brainstorm_path)} --project-dir "$PWD" --foreground'
                    ),
                ],
                "port": brainstorm_port,
            }
        )

    content = json.dumps(
        {
            "version": "0.0.1",
            "configurations": configurations,
        },
        indent=2,
    )
    launch_path.write_text(content + "\n")


# =============================================================================
# Diagnostics and Dependencies
# =============================================================================


@dataclass
class RuntimeInfo:
    """Executable path and version diagnostic for one runtime."""

    path: str | None
    version: str | None


@dataclass
class RuntimeDiagnostics:
    """Runtime diagnostics for critical development toolchains."""

    python: RuntimeInfo
    node: RuntimeInfo
    pnpm: RuntimeInfo
    git: RuntimeInfo

    def format_summary(self) -> str:
        parts: list[str] = []
        for name, info in [
            ("python", self.python),
            ("node", self.node),
            ("pnpm", self.pnpm),
            ("git", self.git),
        ]:
            if info.path:
                v_str = f" ({info.version})" if info.version else ""
                parts.append(f"{name}={info.path}{v_str}")
            else:
                parts.append(f"{name}=<not found>")
        return " ".join(parts)


@dataclass(frozen=True)
class BootstrapToolPins:
    """Exact branch-declared tool versions authorized by the trusted main worktree."""

    node_version: str
    pnpm_version: str
    pnpm_integrity: str


@dataclass(frozen=True)
class BootstrapToolchain:
    """Exact preinstalled Node and pnpm executables for dependency bootstrap."""

    node_path: Path
    node_version: str
    pnpm_path: Path
    pnpm_version: str

    def environment(self) -> dict[str, str]:
        env = os.environ.copy()
        env["MISE_NOT_FOUND_AUTO_INSTALL"] = "false"
        env["MISE_NOT_FOUND_SYSTEM_FALLBACK"] = "false"
        env["PATH"] = f"{self.node_path.parent}{os.pathsep}{env.get('PATH', '')}"
        return env


def _probe_version(
    executable_path: str | Path,
    args: list[str],
    env: dict[str, str] | None = None,
) -> str | None:
    try:
        res = subprocess.run(
            [executable_path, *args],
            capture_output=True,
            text=True,
            timeout=5,
            env=env,
        )
        if res.returncode == 0:
            return res.stdout.strip()
    except Exception:
        pass
    return None


def collect_runtime_diagnostics(
    toolchain: BootstrapToolchain | None = None,
) -> RuntimeDiagnostics:
    """Collect paths and versions for python, node, pnpm, and git.

    Node and pnpm come only from the resolved toolchain, never from PATH: this
    runs in a branch-controlled worktree, where probing PATH could re-enter an
    untrusted mise shim.
    """
    py_info = RuntimeInfo(path=sys.executable, version=platform.python_version())

    if toolchain is not None:
        node_info = RuntimeInfo(
            path=str(toolchain.node_path), version=f"v{toolchain.node_version}"
        )
        pnpm_info = RuntimeInfo(
            path=str(toolchain.pnpm_path), version=toolchain.pnpm_version
        )
    else:
        node_info = RuntimeInfo(path=None, version=None)
        pnpm_info = RuntimeInfo(path=None, version=None)

    git_path = shutil.which("git")
    git_raw = _probe_version(git_path, ["--version"]) if git_path else None
    git_ver = git_raw.removeprefix("git version ") if git_raw else None
    git_info = RuntimeInfo(path=git_path, version=git_ver)

    return RuntimeDiagnostics(
        python=py_info, node=node_info, pnpm=pnpm_info, git=git_info
    )


_EXACT_VERSION_RE = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+")
_PNPM_PACKAGE_MANAGER_RE = re.compile(
    r"pnpm@(?P<version>[0-9]+\.[0-9]+\.[0-9]+)\+sha512\.(?P<integrity>[0-9a-f]{128})"
)


def read_bootstrap_tool_versions(worktree_path: Path) -> BootstrapToolPins:
    """Read the exact Node and integrity-qualified pnpm project pins."""
    try:
        mise_config = tomllib.loads((worktree_path / "mise.toml").read_text())
        node_version = mise_config["tools"]["node"]
    except (OSError, tomllib.TOMLDecodeError, KeyError, TypeError) as exc:
        raise ValueError(f"cannot read mise.toml Node pin: {exc}") from exc
    if not isinstance(node_version, str) or not _EXACT_VERSION_RE.fullmatch(
        node_version
    ):
        raise ValueError("mise.toml [tools].node must be an exact X.Y.Z version")

    try:
        package_config = json.loads((worktree_path / "package.json").read_text())
        package_manager = package_config["packageManager"]
    except (OSError, json.JSONDecodeError, KeyError, TypeError) as exc:
        raise ValueError(f"cannot read package.json packageManager pin: {exc}") from exc
    if not isinstance(package_manager, str):
        raise ValueError("package.json packageManager must be a string")
    pnpm_match = _PNPM_PACKAGE_MANAGER_RE.fullmatch(package_manager)
    if pnpm_match is None:
        raise ValueError(
            "package.json packageManager must be exact pnpm@X.Y.Z+sha512.<128 hex>"
        )

    return BootstrapToolPins(
        node_version=node_version,
        pnpm_version=pnpm_match.group("version"),
        pnpm_integrity=pnpm_match.group("integrity"),
    )


def _resolve_mise_install_root(
    mise_path: str, tool: str, version: str
) -> tuple[Path | None, str | None]:
    env = os.environ.copy()
    env["MISE_NOT_FOUND_AUTO_INSTALL"] = "false"
    env["MISE_NOT_FOUND_SYSTEM_FALLBACK"] = "false"
    try:
        result = subprocess.run(
            [mise_path, "--no-config", "where", f"{tool}@{version}"],
            capture_output=True,
            text=True,
            timeout=10,
            env=env,
        )
    except subprocess.TimeoutExpired:
        return None, "mise where timed out after 10s"
    except OSError as exc:
        return None, f"failed to execute mise: {exc}"
    if result.returncode != 0:
        lines = (result.stderr or result.stdout).strip().splitlines()
        detail = lines[-1] if lines else f"mise where exited {result.returncode}"
        return None, detail

    install_root = Path(result.stdout.strip())
    if not install_root.is_dir():
        return None, f"mise reported missing install directory: {install_root}"
    return install_root, None


def resolve_preinstalled_toolchain(
    worktree_path: Path,
    trusted_worktree_path: Path,
) -> tuple[BootstrapToolchain | None, str | None, str | None]:
    """Resolve tools only when branch pins match the trusted main worktree."""
    try:
        pins = read_bootstrap_tool_versions(worktree_path)
    except ValueError as exc:
        return None, FAILURE_CLASS_TOOLCHAIN_CONFIG, str(exc)
    try:
        trusted_pins = read_bootstrap_tool_versions(trusted_worktree_path)
    except ValueError as exc:
        return (
            None,
            FAILURE_CLASS_TOOLCHAIN_CONFIG,
            f"trusted main worktree toolchain contract is invalid: {exc}",
        )
    if pins != trusted_pins:
        return (
            None,
            FAILURE_CLASS_TOOLCHAIN_CONFIG,
            "worktree Node/pnpm pins do not match the trusted main worktree",
        )

    node_version = pins.node_version
    pnpm_version = pins.pnpm_version

    mise_path = shutil.which("mise")
    if mise_path is None:
        return None, FAILURE_CLASS_MISSING_TOOL, "mise executable not found in PATH"

    node_root, node_error = _resolve_mise_install_root(mise_path, "node", node_version)
    if node_root is None:
        return (
            None,
            FAILURE_CLASS_MISSING_TOOL,
            f"preinstalled node@{node_version} not found: {node_error}",
        )
    pnpm_root, pnpm_error = _resolve_mise_install_root(mise_path, "pnpm", pnpm_version)
    if pnpm_root is None:
        return (
            None,
            FAILURE_CLASS_MISSING_TOOL,
            f"preinstalled pnpm@{pnpm_version} not found: {pnpm_error}",
        )

    node_path = node_root / "bin" / "node"
    pnpm_candidates = [
        # aqua:pnpm/pnpm (pnpm 12+) extracts a flat native binary directly
        # into the install root -- no bin/ or node_modules/ wrapper.
        pnpm_root / "pnpm",
        # npm:pnpm (pnpm <12) layout, kept for rollback/compatibility.
        pnpm_root / "bin" / "pnpm",
        pnpm_root / "node_modules" / ".bin" / "pnpm",
    ]
    pnpm_path = next(
        (
            path
            for path in pnpm_candidates
            if path.is_file() and os.access(path, os.X_OK)
        ),
        None,
    )
    if not node_path.is_file() or not os.access(node_path, os.X_OK):
        return (
            None,
            FAILURE_CLASS_MISSING_TOOL,
            f"preinstalled node@{node_version} has no executable at {node_path}",
        )
    if pnpm_path is None:
        return (
            None,
            FAILURE_CLASS_MISSING_TOOL,
            f"preinstalled pnpm@{pnpm_version} has no pnpm executable",
        )

    toolchain = BootstrapToolchain(
        node_path=node_path,
        node_version=node_version,
        pnpm_path=pnpm_path,
        pnpm_version=pnpm_version,
    )
    actual_node = _probe_version(node_path, ["--version"], toolchain.environment())
    if actual_node != f"v{node_version}":
        return (
            None,
            FAILURE_CLASS_MISSING_TOOL,
            f"node pin mismatch: expected v{node_version}, got {actual_node or '<none>'}",
        )
    actual_pnpm = _probe_version(pnpm_path, ["--version"], toolchain.environment())
    if actual_pnpm != pnpm_version:
        return (
            None,
            FAILURE_CLASS_MISSING_TOOL,
            f"pnpm pin mismatch: expected {pnpm_version}, got {actual_pnpm or '<none>'}",
        )

    return toolchain, None, None


DEFAULT_INSTALL_TIMEOUT: int = 120
MAX_INSTALL_TIMEOUT: int = 150


def resolve_install_timeout() -> int:
    """Determine the install timeout budget in seconds (capped at MAX_INSTALL_TIMEOUT)."""
    env_val = os.environ.get("PINPOINT_WORKTREE_INSTALL_TIMEOUT")
    if env_val:
        try:
            val = int(env_val)
            if val > 0:
                return min(val, MAX_INSTALL_TIMEOUT)
        except ValueError:
            pass
    return DEFAULT_INSTALL_TIMEOUT


def are_dependencies_ready(worktree_path: Path) -> bool:
    """Verify that dependencies are fully installed and linked.

    Checks for node_modules/.modules.yaml (pnpm's completion marker written
    only when linking finishes) rather than node_modules directory existence alone,
    preventing partial installs from falsely reporting ready.
    """
    modules_yaml = worktree_path / "node_modules" / ".modules.yaml"
    return modules_yaml.is_file()


def install_dependencies(
    worktree_path: Path,
    toolchain: BootstrapToolchain,
    timeout: int | None = None,
) -> tuple[bool, str | None, str | None]:
    """Ensure node_modules exists and is completely installed.

    Returns (is_ready, failure_class, detail).
    If node_modules is already present and complete, returns (True, None, None).
    """
    if are_dependencies_ready(worktree_path):
        return True, None, None

    if timeout is None:
        timeout = resolve_install_timeout()

    try:
        res = subprocess.run(
            [str(toolchain.pnpm_path), "install", "--frozen-lockfile"],
            cwd=worktree_path,
            capture_output=True,
            text=True,
            timeout=timeout,
            env=toolchain.environment(),
        )
        if res.returncode == 0:
            return True, None, None

        lines = (res.stderr or res.stdout).strip().splitlines()
        last_line = lines[-1] if lines else f"exit code {res.returncode}"
        return (
            False,
            FAILURE_CLASS_INSTALL,
            f"pnpm install failed (exit {res.returncode}): {last_line}",
        )
    except subprocess.TimeoutExpired:
        return False, FAILURE_CLASS_TIMEOUT, f"pnpm install timed out after {timeout}s"
    except FileNotFoundError:
        return False, FAILURE_CLASS_MISSING_TOOL, "pnpm executable not found"
    except OSError as exc:
        return False, FAILURE_CLASS_INSTALL, f"failed to execute pnpm: {exc}"


# =============================================================================
# Shared with the other worktree scripts
# =============================================================================


def list_worktrees(repo_dir: Path | None = None) -> dict[str, str]:
    """{path: branch} from `git worktree list --porcelain`, main worktree first.

    The branch is "" for a detached HEAD. Paths are as git reports them.
    Raises CalledProcessError (or OSError) when git cannot be asked; each
    caller decides what an unreadable inventory means for it.
    """
    args = ["git", "worktree", "list", "--porcelain"]
    if repo_dir is not None:
        args[1:1] = ["-C", str(repo_dir)]
    result = subprocess.run(args, capture_output=True, text=True, check=True)
    worktrees: dict[str, str] = {}
    current = ""
    for line in result.stdout.splitlines():
        if line.startswith("worktree "):
            current = line[len("worktree ") :]
            worktrees[current] = ""
        elif line.startswith("branch refs/heads/") and current:
            worktrees[current] = line[len("branch refs/heads/") :]
    return worktrees


def nested_worktrees(target: Path, worktrees: Iterable[str]) -> list[str]:
    """The worktrees on disk strictly inside `target`. Removing `target` would
    delete them too, uncommitted work included."""
    parent = target.resolve()
    return sorted(
        path
        for path in worktrees
        if parent in Path(path).resolve().parents and Path(path).is_dir()
    )


def is_main_worktree(path: str | Path) -> bool:
    """The main worktree has `.git` as a directory; linked ones have a file."""
    return (Path(path) / ".git").is_dir()


# =============================================================================
# Main
# =============================================================================


def get_main_worktree(repo_dir: Path | None = None) -> Path:
    """Get the path to the main (first) worktree."""
    worktrees = list_worktrees(repo_dir)
    if not worktrees:
        raise RuntimeError("Could not determine main worktree")
    return Path(next(iter(worktrees)))


def main() -> int:
    worktree_path = Path.cwd().resolve()

    # The main worktree needs no setup.
    try:
        main_wt = get_main_worktree()
        if worktree_path == main_wt.resolve():
            return EXIT_READY
    except (subprocess.CalledProcessError, RuntimeError):
        return EXIT_READY

    dependencies_ready = are_dependencies_ready(worktree_path)
    toolchain: BootstrapToolchain | None = None
    toolchain_failure: tuple[str | None, str | None] = (None, None)
    if not dependencies_ready:
        toolchain, failure_class, detail = resolve_preinstalled_toolchain(
            worktree_path, main_wt
        )
        toolchain_failure = (failure_class, detail)

    diagnostics = collect_runtime_diagnostics(toolchain)
    print(f"worktree_setup: runtimes: {diagnostics.format_summary()}", file=sys.stderr)

    port = dev_port(worktree_path)
    generate_launch_json(worktree_path, port)

    # Verify / install dependencies
    if dependencies_ready:
        is_ready, failure_class, detail = True, None, None
    elif toolchain is None:
        is_ready = False
        failure_class, detail = toolchain_failure
    else:
        is_ready, failure_class, detail = install_dependencies(worktree_path, toolchain)

    print(f"worktree_setup: status=ready dev_port={port}", file=sys.stderr)
    if not is_ready:
        # Best-effort: a failed install must not fail the post-checkout hook,
        # which would make the WorktreeCreate hook delete the new worktree.
        print(
            f"worktree_setup: WARNING dependencies not installed "
            f"(failure_class={failure_class} detail={detail}). "
            "Run `pnpm install --frozen-lockfile` in this worktree.",
            file=sys.stderr,
        )
    return EXIT_READY


if __name__ == "__main__":
    sys.exit(main())
