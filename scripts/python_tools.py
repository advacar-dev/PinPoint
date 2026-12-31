#!/usr/bin/env python3
"""
Run Python with the packages in scripts/requirements.txt available, without
installing them outside this clone.

    python3 scripts/python_tools.py -m yamllint .
    python3 scripts/python_tools.py scripts/check_skill_frontmatter.py

The arguments go to Python unchanged. When the current Python already has the
exact pinned versions (CI, cloud agents), it is used as it is. Otherwise the
first run builds a virtual environment in node_modules/.cache, which Git and
the linters already ignore, and rebuilds it when the pins or Python change.
"""

from __future__ import annotations

import fcntl
import importlib.metadata
import os
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
REQUIREMENTS = REPO_ROOT / "scripts" / "requirements.txt"
VENV = REPO_ROOT / "node_modules" / ".cache" / "pinpoint-python"


def read_pins(requirements: Path) -> dict[str, str]:
    """{package: version} from a file of `name==version` lines and comments."""
    pins: dict[str, str] = {}
    for raw in requirements.read_text(encoding="utf-8").splitlines():
        line = raw.split("#", 1)[0].strip()
        if line:
            name, _, version = line.partition("==")
            pins[name.strip()] = version.strip()
    return pins


def has_pins(pins: dict[str, str]) -> bool:
    """Whether the running Python already has every package at its pin."""
    try:
        return all(importlib.metadata.version(n) == v for n, v in pins.items())
    except importlib.metadata.PackageNotFoundError:
        return False


def ensure_venv(venv: Path, requirements: Path) -> Path:
    """Build `venv` if it is missing or out of date, and return its Python."""
    python = venv / "bin" / "python"
    stamp = venv / "pinpoint-stamp"
    wanted = f"{sys.base_prefix}\n{sys.version}\n{requirements.read_text()}"

    venv.parent.mkdir(parents=True, exist_ok=True)
    # Two checks can start at once; the second waits and finds it built.
    with (venv.parent / f"{venv.name}.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if stamp.is_file() and stamp.read_text() == wanted and python.exists():
            return python
        print(f"python_tools: installing Python packages in {venv}", file=sys.stderr)
        # Output goes to stderr so a caller's stdout holds only the tool's own.
        for command in (
            [sys.executable, "-m", "venv", "--clear", str(venv)],
            [str(python), "-m", "pip", "install", "--quiet"]
            + ["--disable-pip-version-check", "-r", str(requirements)],
        ):
            subprocess.run(command, check=True, stdout=sys.stderr)
        # Last, so an interrupted build is rebuilt rather than trusted.
        stamp.write_text(wanted)
    return python


def main() -> int:
    env = os.environ.copy()
    if has_pins(read_pins(REQUIREMENTS)):
        python = Path(sys.executable)
    else:
        try:
            python = ensure_venv(VENV, REQUIREMENTS)
        except subprocess.CalledProcessError as exc:
            print(
                f"python_tools: could not install scripts/requirements.txt ({exc})",
                file=sys.stderr,
            )
            return 1
        # Child processes that call `python3` get the same packages.
        env["VIRTUAL_ENV"] = str(VENV)
        env["PATH"] = f"{python.parent}{os.pathsep}{env.get('PATH', '')}"
    os.execve(python, [str(python), *sys.argv[1:]], env)


if __name__ == "__main__":
    sys.exit(main())
