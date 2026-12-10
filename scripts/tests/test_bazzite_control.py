"""Tests for the Bazzite control service: game detection, game mode, and the
request checks that keep the switch to Bazzite's own page (PP-4k0)."""

from __future__ import annotations

import importlib.util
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


def test_an_app_with_a_live_tracked_process_is_running():
    assert control.tracked_apps(STARTED, alive=lambda pid: True) == {"1174180": ["101"]}


def test_an_app_steam_removed_is_not_running():
    lines = [*STARTED, "[2026-11-30 18:37:33] Remove 1174180 from running list"]
    assert control.tracked_apps(lines, alive=lambda pid: True) == {}


def test_an_app_whose_processes_are_gone_is_not_running():
    # A crash or reboot leaves adds with no remove; the PIDs no longer exist.
    assert control.tracked_apps(STARTED, alive=lambda pid: False) == {}


def test_an_ignored_app_is_not_a_game(monkeypatch, tmp_path):
    # Discord added to Steam is tracked like any game.
    monkeypatch.setattr(control, "IGNORED", tmp_path / "ignored.json")
    monkeypatch.setattr(
        control, "running_apps", lambda: {"1174180": ["101"], "3141592653": ["7"]}
    )
    control.set_ignored("3141592653", True)
    assert control.running_games() == {"1174180"}
    control.set_ignored("3141592653", False)
    assert control.running_games() == {"1174180", "3141592653"}


def test_a_steam_game_is_named_from_its_manifest(monkeypatch, tmp_path):
    monkeypatch.setattr(control, "STEAM", tmp_path)
    (tmp_path / "steamapps").mkdir()
    (tmp_path / "steamapps/appmanifest_1174180.acf").write_text(
        '"AppState"\n{\n\t"appid"\t\t"1174180"\n\t"name"\t\t"Red Dead Redemption 2"\n}'
    )
    assert control.app_name("1174180", []) == "Red Dead Redemption 2"
    assert control.app_name("999", []) == "App 999"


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
    monkeypatch.setattr(control, "IGNORED", tmp_path / "ignored.json")
    monkeypatch.setattr(control, "DRAIN_FLAG", tmp_path / "drain")
    monkeypatch.setattr(control, "IMAGE_RESULT", tmp_path / "image-update.json")
    monkeypatch.setattr(control, "WIND_DOWN_MIN", 5)
    monkeypatch.setattr(control, "AUTO_OFF_MIN", 15)
    monkeypatch.setattr(control, "log", lambda _msg: None)
    monkeypatch.setattr(control, "running_apps", dict)
    services = {
        "gh-runner.service": True,
        "docker.service": True,
        "ci-image.service": False,
        "ci-image-manual.service": False,
    }
    world = {"crabbox_busy": False, "ran": [], "services": services}

    def sh(*cmd):
        world["ran"].append(" ".join(cmd))
        services[cmd[-1]] = "start" in cmd
        return True

    monkeypatch.setattr(control, "sh", sh)
    monkeypatch.setattr(control, "unit_active", lambda unit, user=False: services[unit])
    monkeypatch.setattr(control, "crabbox_busy", lambda: world["crabbox_busy"])
    return world


def test_switching_on_takes_no_new_work_but_lets_running_work_go_on(box):
    box["crabbox_busy"] = True
    control.start_game_mode("test", 1000.0)
    gm = control.game_mode()
    assert gm["deadline"] == 1000.0 + 5 * 60 and not gm["stopped"]
    assert control.DRAIN_FLAG.exists()  # leases withdrawn; runs already here go on
    assert box["ran"] == []  # nothing stopped yet: a crabbox job is running


def test_docker_stops_at_once_when_no_crabbox_job_runs(box):
    control.start_game_mode("test", 1000.0)
    assert box["ran"] == ["systemctl --user stop docker.service"]
    assert not control.game_mode()["stopped"]  # the runner is still draining


def test_the_wind_down_ends_when_the_runner_has_drained(box):
    control.start_game_mode("test", 1000.0)
    box["services"]["gh-runner.service"] = False  # its last run finished
    control.finish_wind_down(1100.0)
    assert control.game_mode()["stopped"]


def test_the_deadline_stops_whatever_is_still_running(box):
    box["crabbox_busy"] = True
    control.start_game_mode("test", 1000.0)
    control.finish_wind_down(1000.0 + 5 * 60)
    assert "systemctl stop gh-runner.service" in box["ran"]
    assert "systemctl --user stop docker.service" in box["ran"]
    assert control.game_mode()["stopped"]


def test_end_everything_now_skips_the_wait(box):
    box["crabbox_busy"] = True
    control.start_game_mode("test", 1000.0)
    control.start_game_mode("test", 1010.0, at_once=True)
    assert "systemctl stop gh-runner.service" in box["ran"]
    assert control.game_mode()["stopped"]


def test_switching_off_starts_docker_and_the_runner(box):
    control.start_game_mode("test", 1000.0, at_once=True)
    control.end_game_mode("test")
    assert not control.FLAG.exists() and not control.DRAIN_FLAG.exists()
    assert box["ran"][-2:] == [
        "systemctl --user start docker.service",
        "systemctl start gh-runner.service",
    ]


def test_switching_off_mid_wind_down_keeps_the_runner_going(box):
    control.start_game_mode("test", 1000.0)  # still draining: the unit is active
    control.end_game_mode("test")
    assert not control.DRAIN_FLAG.exists()  # the supervisor reopens its leases
    assert "systemctl stop gh-runner.service" not in box["ran"]
    assert "systemctl start gh-runner.service" not in box["ran"]


def test_switching_off_restores_only_what_was_running_before(box):
    # Tim had switched the runner off with `ci-runner off` before playing.
    box["services"]["gh-runner.service"] = False
    control.start_game_mode("test", 1000.0, at_once=True)
    control.end_game_mode("test")
    assert "systemctl start gh-runner.service" not in box["ran"]
    assert "systemctl --user start docker.service" in box["ran"]


def test_a_drained_runner_counts_as_off_before_game_mode(box):
    control.DRAIN_FLAG.touch()  # `ci-runner off` still finishing its runs
    control.start_game_mode("test", 1000.0)
    assert control.game_mode()["restore"]["runner"] is False


def test_switched_on_by_hand_with_no_game_it_stays_on(box):
    control.start_game_mode("test", 1000.0, at_once=True)
    assert control.game_tick(None, 1000.0) is None
    assert control.game_tick(None, 1000.0 + 60 * 60) is None
    assert control.game_mode()


def test_switched_on_by_hand_then_a_game_ends_it_switches_off(box, monkeypatch):
    control.start_game_mode("test", 1000.0, at_once=True)
    monkeypatch.setattr(control, "running_apps", lambda: {"1174180": ["101"]})
    control.game_tick(None, 1010.0)
    assert control.game_mode()["saw_game"]
    monkeypatch.setattr(control, "running_apps", dict)
    since = control.game_tick(None, 2000.0)
    assert control.game_tick(since, 2000.0 + 15 * 60) is None
    assert control.game_mode() is None


def test_the_whole_log_is_read_and_reparsed_only_when_it_changes(monkeypatch, tmp_path):
    log = tmp_path / "gameprocess_log.txt"
    filler = "[2026-11-30 17:45:00] AppID 1174180 something else\n" * 20000
    log.write_text(STARTED[1] + "\n" + filler)  # the add is far back
    monkeypatch.setattr(control, "STEAM_LOG", log)
    monkeypatch.setattr(control, "pid_alive", lambda pid: True)
    monkeypatch.setattr(control, "_log_cache", {"key": None, "lines": []})
    assert control.running_apps() == {"1174180": ["101"]}
    reads = []
    real = control.Path.read_bytes
    monkeypatch.setattr(
        control.Path, "read_bytes", lambda self: reads.append(self) or real(self)
    )
    control.running_apps()
    assert reads == []  # unchanged: served from the cache


def test_a_steam_game_switches_game_mode_on(box, monkeypatch):
    monkeypatch.setattr(control, "running_apps", lambda: {"1174180": ["101"]})
    monkeypatch.setattr(control, "app_name", lambda app, pids: "Red Dead Redemption 2")
    assert control.game_tick(None, 1000.0) is None
    assert control.game_mode()["reason"] == "Red Dead Redemption 2"


def test_an_ignored_app_does_not_switch_game_mode_on(box, monkeypatch):
    monkeypatch.setattr(control, "running_apps", lambda: {"3141592653": ["7"]})
    control.set_ignored("3141592653", True)
    control.game_tick(None, 1000.0)
    assert control.game_mode() is None


def test_a_game_switched_off_by_hand_stays_off_until_it_ends(box, monkeypatch):
    monkeypatch.setattr(control, "running_apps", lambda: {"1174180": ["101"]})
    control.OVERRIDE.touch()
    control.game_tick(None, 1000.0)
    assert control.game_mode() is None
    monkeypatch.setattr(control, "running_apps", dict)
    control.game_tick(None, 1010.0)
    assert not control.OVERRIDE.exists()  # the next game switches it on again


def test_game_mode_switches_itself_off_15_minutes_after_the_last_game(box):
    control.start_game_mode("test", 1000.0, at_once=True, trigger="steam")
    since = control.game_tick(None, 2000.0)
    assert since == 2000.0 and control.game_mode()
    assert control.game_tick(since, 2000.0 + 14 * 60) == since
    assert control.game_tick(since, 2000.0 + 15 * 60) is None
    assert control.game_mode() is None


def test_auto_off_can_be_disabled(box, monkeypatch):
    monkeypatch.setattr(control, "AUTO_OFF_MIN", 0)
    control.start_game_mode("test", 1000.0, at_once=True, trigger="steam")
    assert control.game_tick(None, 1e9) is None
    assert control.game_mode()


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


def _row(ts, cpu, mem="9000"):
    return f"{ts},{cpu},{mem},61819,1,2,3,4,5,6,7,0,0.1\n"


def test_long_windows_are_bucketed_and_keep_their_peaks():
    rows = [
        _row(f"2026-12-05T12:{i // 60:02d}:{i % 60:02d}-0600", i % 7)
        for i in range(3000)
    ]
    out = control.downsample(rows, limit=100)
    assert len(out) <= 100
    assert max(float(r.split(",")[1]) for r in out) == 6  # the peak survives
    assert out[0].startswith("2026-12-05T12:00:00-0600")


def test_usage_since_skips_a_partial_last_line(monkeypatch, tmp_path):
    usage = tmp_path / "usage.csv"
    now = control.time.time()
    stamp = control.time.strftime("%Y-%m-%dT%H:%M:%S-0600", control.time.localtime(now))
    usage.write_text(control.HEADER + _row(stamp, 50) + stamp + ",12")  # mid-append
    monkeypatch.setattr(control, "USAGE", usage)
    lines = control.usage_since(1).splitlines()
    assert lines[0] + "\n" == control.HEADER
    assert len(lines) == 2 and lines[1].split(",")[1] == "50"


def test_a_switch_off_during_a_tick_is_not_undone(box, monkeypatch):
    control.start_game_mode("test", 1000.0, at_once=True)
    monkeypatch.setattr(control, "running_apps", lambda: {"1174180": ["101"]})
    real = control.game_mode
    calls = []

    def game_mode_then_switched_off():
        calls.append(1)
        if len(calls) == 3:  # after the tick read the flag, Tim switched off
            control.FLAG.unlink(missing_ok=True)
        return real()

    monkeypatch.setattr(control, "game_mode", game_mode_then_switched_off)
    control.game_tick(None, 1010.0)
    assert not control.FLAG.exists()


def test_a_tail_read_drops_the_fragment_it_starts_in(monkeypatch, tmp_path):
    usage = tmp_path / "usage.csv"
    now = control.time.time()
    stamp = control.time.strftime("%Y-%m-%dT%H:%M:%S-0600", control.time.localtime(now))
    usage.write_text(control.HEADER + _row(stamp, 11) * 50 + _row(stamp, 22))
    monkeypatch.setattr(control, "USAGE", usage)
    # Read only the last row and a bit: the read starts inside the row before it.
    monkeypatch.setattr(control, "ROW_BYTES", len(_row(stamp, 22)) + 5)
    monkeypatch.setattr(control, "SAMPLE_EVERY", 3600)
    rows = control.usage_since(1).splitlines()[1:]
    assert rows == [_row(stamp, 22).rstrip("\n")]


def test_game_mode_stops_an_image_build_at_once(box):
    box["services"]["ci-image.service"] = True
    control.start_game_mode("Hades", now=1000.0)
    assert "systemctl --user stop ci-image.service" in box["ran"]
    assert control.read_json(control.IMAGE_RESULT)["result"] == "stopped: game mode"
    assert box["services"]["gh-runner.service"]  # the runner still finishes its run


@pytest.mark.parametrize(
    ("reported", "running"),
    [("active", True), ("activating", True), ("inactive", False), ("failed", False)],
)
def test_a_oneshot_build_counts_as_running_while_it_runs(
    monkeypatch, reported, running
):
    class Done:
        stdout = reported + "\n"

    monkeypatch.setattr(control.subprocess, "run", lambda *a, **k: Done())
    assert control.unit_active("ci-image.service", user=True) is running
