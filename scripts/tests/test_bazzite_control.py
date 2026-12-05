"""Tests for the Bazzite control service: game detection, game mode, and the
request checks that keep the switch to Bazzite's own page (PP-4k0)."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location(
    "bazzite_control", ROOT / "scripts" / "bazzite-runner" / "control.py"
)
assert spec and spec.loader
control = importlib.util.module_from_spec(spec)
spec.loader.exec_module(control)


# --- Is a Steam game running? -------------------------------------------------

STARTED = [
    "[2026-11-30 17:44:50] AppID 1174180 adding PID 100 as a tracked process",
    "[2026-11-30 17:44:50] AppID 1174180 adding PID 101 as a tracked process",
    "[2026-11-30 17:44:51] AppID 1174180 no longer tracking PID 100, exit code -1",
]


def test_a_game_with_a_live_tracked_process_is_running():
    assert control.tracked_games(STARTED, alive=lambda pid: True) == {"1174180"}


def test_a_game_steam_removed_is_not_running():
    lines = [*STARTED, "[2026-11-30 18:37:33] Remove 1174180 from running list"]
    assert control.tracked_games(lines, alive=lambda pid: True) == set()


def test_a_game_whose_processes_are_gone_is_not_running():
    # A crash or reboot leaves adds with no remove; the PIDs no longer exist.
    assert control.tracked_games(STARTED, alive=lambda pid: False) == set()


def test_only_still_tracked_pids_count():
    alive = {"100"}.__contains__  # 100 was dropped from tracking; 101 is gone
    assert control.tracked_games(STARTED, alive=alive) == set()


# --- Requests -----------------------------------------------------------------

HOSTS = {"100.87.228.116:8099", "bazzite:8099", "bazzite.tailed493f.ts.net:8099"}


def test_page_reads_are_allowed_by_bazzites_own_names():
    assert control.request_ok("GET", {"Host": "bazzite:8099"}, HOSTS) is None


def test_another_host_name_is_refused():
    # DNS rebinding: another site's name resolving to Bazzite's address.
    assert control.request_ok("GET", {"Host": "evil.example:8099"}, HOSTS)


@pytest.mark.parametrize(
    "headers",
    [
        {"Host": "bazzite:8099"},  # a plain form post from another page
        {
            "Host": "bazzite:8099",
            "X-Bazzite-Control": "1",
            "Origin": "https://evil.example",
        },
    ],
)
def test_a_switch_from_anywhere_but_this_page_is_refused(headers):
    assert control.request_ok("POST", headers, HOSTS)


@pytest.mark.parametrize("origin", [None, "http://bazzite:8099"])
def test_a_switch_from_this_page_or_ci_runner_is_allowed(origin):
    headers = {"Host": "bazzite:8099", "X-Bazzite-Control": "1"}
    if origin:
        headers["Origin"] = origin
    assert control.request_ok("POST", headers, HOSTS) is None


# --- Game mode ----------------------------------------------------------------


@pytest.fixture
def box(monkeypatch, tmp_path):
    """Game-mode paths in tmp_path, a recorder for commands, and service state."""
    monkeypatch.setattr(control, "FLAG", tmp_path / "game-mode")
    monkeypatch.setattr(control, "OVERRIDE", tmp_path / "game-override")
    monkeypatch.setattr(control, "DRAIN_FLAG", tmp_path / "drain")
    monkeypatch.setattr(control, "log", lambda _msg: None)
    services = {"gh-runner.service": True, "docker.service": True}
    ran = []

    def sh(*cmd):
        ran.append(" ".join(cmd))
        unit = cmd[-1]
        if "stop" in cmd:
            services[unit] = False
        if "start" in cmd:
            services[unit] = True
        return True

    monkeypatch.setattr(control, "sh", sh)
    monkeypatch.setattr(control, "unit_active", lambda unit, user=False: services[unit])
    return {"ran": ran, "services": services, "tmp": tmp_path}


def test_game_mode_on_drains_the_runner_and_stops_docker(box, monkeypatch):
    monkeypatch.setattr(control, "CI_ON_GAME", "drain")
    control.set_game_mode(True, "test")
    assert json.loads(control.FLAG.read_text())["reason"] == "test"
    assert control.DRAIN_FLAG.exists()  # runs already there finish, then it exits
    assert "systemctl --user stop docker.service" in box["ran"]
    assert "systemctl stop gh-runner.service" not in box["ran"]


def test_game_mode_on_can_stop_ci_at_once(box, monkeypatch):
    monkeypatch.setattr(control, "CI_ON_GAME", "stop")
    control.set_game_mode(True, "test")
    assert "systemctl stop gh-runner.service" in box["ran"]


def test_game_mode_off_starts_docker_and_the_runner(box):
    control.set_game_mode(True, "test")
    box["services"]["gh-runner.service"] = False  # the drain finished
    control.set_game_mode(False, "test")
    assert not control.FLAG.exists()
    assert not control.DRAIN_FLAG.exists()
    assert box["ran"][-2:] == [
        "systemctl --user start docker.service",
        "systemctl start gh-runner.service",
    ]


def test_game_mode_off_mid_drain_keeps_the_runner_instead_of_restarting_it(box):
    control.set_game_mode(True, "test")  # still draining: the unit is active
    control.set_game_mode(False, "test")
    assert not control.DRAIN_FLAG.exists()  # the supervisor reopens its leases
    assert "systemctl start gh-runner.service" not in box["ran"]
    assert "systemctl stop gh-runner.service" not in box["ran"]


def test_a_steam_game_switches_game_mode_on(box, monkeypatch):
    monkeypatch.setattr(control, "running_games", lambda: {"1174180"})
    assert control.game_tick(None, 1000.0) is None
    assert "1174180" in control.game_mode()["reason"]


def test_a_game_turned_off_by_hand_stays_off_until_it_ends(box, monkeypatch):
    monkeypatch.setattr(control, "running_games", lambda: {"1174180"})
    control.OVERRIDE.touch()
    control.game_tick(None, 1000.0)
    assert control.game_mode() is None
    monkeypatch.setattr(control, "running_games", set)
    control.game_tick(None, 1010.0)
    assert not control.OVERRIDE.exists()  # the next game switches it on again


def test_game_mode_stays_on_after_the_game_by_default(box, monkeypatch):
    monkeypatch.setattr(control, "AUTO_OFF_MIN", 0)
    monkeypatch.setattr(control, "running_games", set)
    control.set_game_mode(True, "test")
    assert control.game_tick(None, 1000.0) is None
    assert control.game_mode()


def test_game_mode_can_switch_itself_off_after_an_idle_spell(box, monkeypatch):
    monkeypatch.setattr(control, "AUTO_OFF_MIN", 15)
    monkeypatch.setattr(control, "running_games", set)
    control.set_game_mode(True, "test")
    since = control.game_tick(None, 1000.0)
    assert since == 1000.0 and control.game_mode()
    assert control.game_tick(since, 1000.0 + 15 * 60) is None
    assert control.game_mode() is None


# --- Usage rows ---------------------------------------------------------------


def test_trim_keeps_recent_rows(tmp_path, monkeypatch):
    usage = tmp_path / "usage.csv"
    usage.write_text(
        control.HEADER
        + "2000-01-01T00:00:00-0600,1,2,3,4,5,6,7,8,9,10,0,0.1\n"
        + "2999-01-01T00:00:00-0600,1,2,3,4,5,6,7,8,9,10,0,0.1\n"
    )
    control.trim(usage, 86400)
    lines = usage.read_text().splitlines()
    assert lines[0] + "\n" == control.HEADER
    assert [line[:4] for line in lines[1:]] == ["2999"]
