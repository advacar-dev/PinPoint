"""scripts/python_tools.py keeps scripts/requirements.txt inside the clone."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "scripts"))

import python_tools


@pytest.fixture
def requirements(tmp_path: Path) -> Path:
    path = tmp_path / "requirements.txt"
    path.write_text("# a comment\nalpha==1.0.0\n\nbeta==2.0.0  # why\n")
    return path


@pytest.fixture
def commands(monkeypatch: pytest.MonkeyPatch) -> list[list[str]]:
    """Record the build commands, creating only the venv's Python."""
    calls: list[list[str]] = []

    def fake_run(command: list[str], **_kwargs: object) -> None:
        calls.append(command)
        if "venv" in command:
            python = Path(command[-1]) / "bin" / "python"
            python.parent.mkdir(parents=True, exist_ok=True)
            python.touch()

    monkeypatch.setattr(python_tools.subprocess, "run", fake_run)
    return calls


def test_every_requirement_is_an_exact_pin() -> None:
    pins = python_tools.read_pins(python_tools.REQUIREMENTS)
    assert {"pytest", "pytest-xdist", "pyyaml", "yamllint"} <= set(pins)
    assert all(pins.values()), f"every requirement needs `==version`: {pins}"


def test_read_pins_skips_comments(requirements: Path) -> None:
    assert python_tools.read_pins(requirements) == {"alpha": "1.0.0", "beta": "2.0.0"}


@pytest.mark.parametrize(
    ("pins", "expected"),
    [
        ({"pytest": pytest.__version__}, True),
        ({"pytest": "0.0.1"}, False),
        ({"pytest": pytest.__version__, "pinpoint-no-such-package": "1.0"}, False),
    ],
)
def test_current_python_is_used_only_at_the_exact_pins(
    pins: dict[str, str], expected: bool
) -> None:
    assert python_tools.has_pins(pins) is expected


def test_venv_is_built_once_and_rebuilt_when_the_pins_change(
    tmp_path: Path, requirements: Path, commands: list[list[str]]
) -> None:
    venv = tmp_path / "cache" / "python"

    python = python_tools.ensure_venv(venv, requirements)
    assert python == venv / "bin" / "python"
    assert len(commands) == 2
    # The install runs with the venv's own Python, never the shared one.
    assert commands[1][0] == str(python)

    python_tools.ensure_venv(venv, requirements)
    assert len(commands) == 2

    requirements.write_text("alpha==1.0.1\n")
    python_tools.ensure_venv(venv, requirements)
    assert len(commands) == 4


def test_a_failed_install_is_retried(
    tmp_path: Path,
    requirements: Path,
    commands: list[list[str]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    venv = tmp_path / "cache" / "python"
    record = python_tools.subprocess.run

    def fail_pip(command: list[str], **kwargs: object) -> None:
        record(command, **kwargs)
        if "pip" in command:
            raise subprocess.CalledProcessError(1, command)

    monkeypatch.setattr(python_tools.subprocess, "run", fail_pip)
    with pytest.raises(subprocess.CalledProcessError):
        python_tools.ensure_venv(venv, requirements)

    monkeypatch.setattr(python_tools.subprocess, "run", record)
    python_tools.ensure_venv(venv, requirements)
    assert len(commands) == 4


def test_the_venv_stays_inside_the_clone_and_out_of_git() -> None:
    assert python_tools.VENV.is_relative_to(REPO_ROOT / "node_modules")
