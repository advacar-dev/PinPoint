"""Tests for the daily check of the Bazzite runner's VM image (PP-4k0)."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location(
    "bazzite_image_update", ROOT / "scripts" / "bazzite-runner" / "image_update.py"
)
assert spec and spec.loader
image_update = importlib.util.module_from_spec(spec)
spec.loader.exec_module(image_update)

DAY = 86400
NOW = 1_800_000_000.0
WANT = {"runner": "2.338.2", "playwright": "1.65.1", "supabase": "2.122.1"}


def test_versions_come_from_mains_own_files():
    versions = image_update.parse_versions(
        (ROOT / "pnpm-lock.yaml").read_text(),
        (ROOT / "mise.toml").read_text(),
        json.dumps({"tag_name": "v2.338.2"}),
    )
    assert versions["runner"] == "2.338.2"
    assert versions["playwright"][0].isdigit()
    assert versions["supabase"][0].isdigit()


def test_playwright_is_the_version_the_root_package_installs():
    lockfile = """lockfileVersion: '9.0'
# a peer suffix that names another Playwright: (@playwright/test@1.50.0)
importers:
  .:
    devDependencies:
      '@playwright/test':
        specifier: 1.66.0-beta.1
        version: 1.66.0-beta.1
"""
    versions = image_update.parse_versions(
        lockfile, 'supabase = "2.1.0"', '{"tag_name": "v2.339.0"}'
    )
    assert versions["playwright"] == "1.66.0-beta.1"


def test_a_missing_version_is_an_error_not_a_build():
    with pytest.raises(ValueError):
        image_update.parse_versions("", 'supabase = "2.1.0"', '{"tag_name": "v2"}')


def test_a_current_image_needs_nothing():
    stamp = {**WANT, "built": NOW - 3 * DAY}
    assert image_update.reasons(stamp, WANT, NOW) == []


def test_any_moved_version_rebuilds():
    stamp = {**WANT, "supabase": "2.120.0", "built": NOW - DAY}
    assert image_update.reasons(stamp, WANT, NOW) == ["supabase 2.120.0 -> 2.122.1"]


def test_an_old_image_rebuilds_for_ubuntus_updates():
    stamp = {**WANT, "built": NOW - 20 * DAY}
    assert image_update.reasons(stamp, WANT, NOW) == ["20 days old"]


def test_an_image_without_a_stamp_rebuilds():
    assert image_update.reasons(None, WANT, NOW)


@pytest.fixture
def box(monkeypatch, tmp_path):
    """State paths in tmp_path, fixed versions, and a recorder for builds."""
    monkeypatch.setattr(image_update, "STATE", tmp_path)
    monkeypatch.setattr(image_update, "FLAG", tmp_path / "game-mode")
    monkeypatch.setattr(image_update, "RESULT", tmp_path / "image-update.json")
    monkeypatch.setattr(image_update, "STAMP", tmp_path / "golden.json")
    monkeypatch.setattr(image_update, "LOCK", tmp_path / "image-build.lock")
    monkeypatch.setattr(image_update, "log", lambda _msg: None)
    monkeypatch.setattr(image_update, "wanted", lambda: dict(WANT))
    builds = []

    class Done:
        returncode = 0

    def run(cmd, check):
        builds.append(cmd[2:])
        return Done()

    monkeypatch.setattr(image_update.subprocess, "run", run)
    return tmp_path, builds


def result(tmp_path):
    return json.loads((tmp_path / "image-update.json").read_text())["result"]


def test_game_mode_builds_nothing(box):
    tmp_path, builds = box
    (tmp_path / "game-mode").write_text("{}")
    assert image_update.main(["--force"]) == 0
    assert builds == []
    assert result(tmp_path) == "skipped: game mode"


def test_a_stale_image_is_rebuilt_with_mains_versions(box):
    tmp_path, builds = box
    assert image_update.main([]) == 0
    assert builds == [["1.65.1", "2.122.1", "2.338.2"]]
    assert result(tmp_path) == "rebuilt"


def test_a_current_image_is_left_alone_unless_forced(box, monkeypatch):
    tmp_path, builds = box
    monkeypatch.setattr(image_update.time, "time", lambda: NOW)
    (tmp_path / "golden.json").write_text(json.dumps({**WANT, "built": NOW - DAY}))
    assert image_update.main([]) == 0
    assert builds == []
    assert result(tmp_path) == "current"
    assert image_update.main(["--force"]) == 0
    assert len(builds) == 1


def test_build_script_stamps_the_versions_the_check_reads():
    script = (ROOT / "scripts" / "bazzite-runner" / "build-golden.sh").read_text()
    for key in ("runner", "playwright", "supabase", "built"):
        assert f'"{key}": ' in script


def test_a_second_build_leaves_the_running_one_alone(box):
    tmp_path, builds = box
    with (tmp_path / "image-build.lock").open("w") as held:
        image_update.fcntl.flock(held, image_update.fcntl.LOCK_EX)
        assert image_update.main(["--force"]) == 0
    assert builds == []
