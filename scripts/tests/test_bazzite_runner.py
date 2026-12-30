"""Policy tests for the Bazzite CI runner (PP-4k0).

The supervisor and watchdog run on Bazzite and in a scheduled workflow, so
nothing else exercises their routing and admission rules before they act on
real CI runs. These tests pin the rules that keep Bazzite from ever blocking CI:
the lease's string ordering, which runs the supervisor serves, and the routing
expression every CI job carries.
"""

from __future__ import annotations

import importlib.util
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
RUNNER_DIR = ROOT / "scripts" / "bazzite-runner"
CI = ROOT / ".github" / "workflows" / "ci.yml"
WATCHDOG_WORKFLOW = ROOT / ".github" / "workflows" / "bazzite-watchdog.yaml"


def _load(name: str):
    spec = importlib.util.spec_from_file_location(
        f"bazzite_{name}", RUNNER_DIR / f"{name}.py"
    )
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


supervisor = _load("supervisor")
watchdog = _load("watchdog")

NOW = datetime(2026, 11, 22, 23, 0, 0, tzinfo=timezone.utc)
TS = "%Y-%m-%dT%H:%M:%SZ"


def _run(
    run_id=100,
    event="pull_request",
    branch="feat/x",
    actor="timothyfroehlich",
    trigger=None,
    head="advacar-dev/PinPoint",
    created="2026-11-22T22:59:00Z",
):
    return {
        "id": run_id,
        "event": event,
        "head_branch": branch,
        "head_repository": {"full_name": head},
        "actor": {"login": actor},
        "triggering_actor": {"login": trigger or actor},
        "created_at": created,
    }


def _job(labels, job_id=1, status="queued", created="2026-11-22T22:59:00Z"):
    return {
        "id": job_id,
        "labels": labels,
        "status": status,
        "created_at": created,
        "name": "job",
    }


# --- Lease ordering: ci.yml compares these as strings ----------------------


def test_accepting_lease_sorts_after_the_events_it_should_route():
    lease = supervisor.lease_value(NOW)
    assert lease == (NOW + timedelta(seconds=90)).strftime(TS)
    assert lease > NOW.strftime(TS)
    assert lease < (NOW + timedelta(minutes=2)).strftime(TS)


@pytest.mark.parametrize("idle", ["0", supervisor.busy_value(NOW)])
def test_off_and_busy_leases_route_nothing(idle):
    # Any event time GitHub can send starts with the year, so a lease starting
    # with a lower digit compares below it.
    assert not idle > "2000-01-01T00:00:00Z"
    assert not idle > NOW.strftime(TS)


# --- Which runs the supervisor serves --------------------------------------


@pytest.mark.parametrize(
    "actor", ["timothyfroehlich", "timothyfroehlich-agent", "pinpoint-agent[bot]"]
)
@pytest.mark.parametrize("label_suffix", ["", "-l"])
def test_serves_trusted_same_repo_pr_run_on_its_own_label(actor, label_suffix):
    run = _run(actor=actor)
    assert supervisor.candidate(run)
    assert supervisor.refusal(run, _job([f"pinpoint-run-100{label_suffix}"])) is None


@pytest.mark.parametrize("agent", ["pinpoint-agent[bot]", "timothyfroehlich-agent"])
def test_serves_mixed_tim_and_pinpoint_agent_actor_and_trigger(agent):
    run = _run(actor="timothyfroehlich", trigger=agent)
    assert supervisor.candidate(run)
    assert supervisor.refusal(run, _job(["pinpoint-run-100"])) is None
    reverse = _run(actor=agent, trigger="timothyfroehlich")
    assert supervisor.candidate(reverse)
    assert supervisor.refusal(reverse, _job(["pinpoint-run-100"])) is None


@pytest.mark.parametrize(
    "queued_by", ["timothyfroehlich", "github-merge-queue[bot]", "another-maintainer"]
)
def test_serves_merge_queue_run_whoever_queued_it(queued_by):
    # ci.yml routes every merge-queue run while the lease is fresh, so refusing
    # one here would cancel it and drop its PR from the queue.
    run = _run(
        event="merge_group",
        branch="gh-readonly-queue/main/pr-2629-583ef9e",
        actor=queued_by,
    )
    assert supervisor.candidate(run)
    assert supervisor.refusal(run, _job(["pinpoint-run-100-l"])) is None


def test_serves_merge_queue_run():
    run = _run(event="merge_group", branch="gh-readonly-queue/main/pr-2629-583ef9e")
    assert supervisor.refusal(run, _job(["pinpoint-run-100-l"])) is None


@pytest.mark.parametrize(
    ("run", "labels"),
    [
        (_run(actor="dependabot[bot]"), ["pinpoint-run-100"]),
        (_run(trigger="someone-else"), ["pinpoint-run-100"]),
        (_run(head="a-fork/PinPoint"), ["pinpoint-run-100"]),
        (_run(event="push", branch="main"), ["pinpoint-run-100"]),
        (
            _run(event="merge_group", branch="feature/not-the-queue"),
            ["pinpoint-run-100"],
        ),
        (_run(), ["pinpoint-run-999"]),  # another run's label
        (_run(), ["self-hosted"]),
        (_run(), ["pinpoint-run-100", "linux"]),
    ],
)
def test_refuses_everything_else(run, labels):
    assert supervisor.refusal(run, _job(labels)) is not None


def test_jit_config_is_owner_only(monkeypatch, tmp_path):
    # PP-m39ur: the seed inputs carry a runner registration; another local user
    # must not be able to read them while a VM is pending.
    monkeypatch.setattr(supervisor, "JOBS", tmp_path / "jobs")
    monkeypatch.setattr(
        supervisor,
        "api",
        lambda *_a, **_k: {"runner": {"id": 7}, "encoded_jit_config": "SECRET"},
    )
    seen = {}

    def fake_run(cmd, **_kwargs):
        if cmd[0] == supervisor.XORRISO:
            job_dir = Path(cmd[cmd.index("-o") + 1]).parent
            seen["path"] = job_dir
            seen["dir"] = job_dir.stat().st_mode & 0o777
            seen["user-data"] = (job_dir / "user-data").stat().st_mode & 0o777
            seen["text"] = (job_dir / "user-data").read_text()

    monkeypatch.setattr(supervisor.subprocess, "run", fake_run)
    monkeypatch.setattr(supervisor.subprocess, "Popen", lambda *_a, **_k: None)
    monkeypatch.setattr(supervisor, "vms", {})
    monkeypatch.setattr(supervisor, "admitted", {})
    monkeypatch.setattr(supervisor, "log", lambda _msg: None)
    old = supervisor.os.umask(0o022)  # systemd's default, the case the fix covers
    try:
        supervisor.spawn(_run(), _job(["pinpoint-run-100"]))
    finally:
        supervisor.os.umask(old)
    job_dir = seen.pop("path")
    assert seen == {"dir": 0o700, "user-data": 0o600, "text": seen["text"]}
    assert "SECRET" in seen["text"]
    assert job_dir.parent == supervisor.JOBS
    assert job_dir.is_dir()  # the VM's directory stays; only the plain-text copy goes
    assert not (job_dir / "user-data").exists()


def test_service_unit_keeps_its_state_owner_only():
    unit = (RUNNER_DIR / "gh-runner.service").read_text().splitlines()
    assert "StateDirectoryMode=0700" in unit
    assert "UMask=0077" in unit


# --- A VM that dies mid-job (PP-gakbw) --------------------------------------


def test_runner_names_differ_for_the_same_job():
    # The dead VM's runner can stay registered; reusing its name returns 409.
    first = supervisor.runner_name(100, 7, 1_700_000_000)
    again = supervisor.runner_name(100, 7, 1_700_000_001)
    assert first != again
    assert first.startswith(f"{supervisor.NAME_PREFIX}100-7-")
    assert len(first) <= 64


def test_one_failed_spawn_does_not_stop_the_others(monkeypatch):
    run = _run()
    jobs = [_job(["pinpoint-run-100"], job_id=i) for i in (1, 2, 3)]
    monkeypatch.setattr(supervisor, "run_jobs", lambda _full: [(run, jobs)])
    monkeypatch.setattr(supervisor, "vms", {})
    monkeypatch.setattr(supervisor, "log", lambda _msg: None)
    started = []

    def spawn(_run, job):
        if job["id"] == 1:
            raise supervisor.urllib.error.HTTPError("u", 409, "Conflict", None, None)
        started.append(job["id"])

    monkeypatch.setattr(supervisor, "spawn", spawn)
    supervisor.serve_once(full=False)
    assert started == [2, 3]


def _vm(run_id, label, name, queue=False):
    return {"run_id": run_id, "label": label, "name": name, "queue": queue}


def test_a_job_whose_vm_took_another_job_still_gets_one():
    # PP-gakbw follow-up: the VM started for E2E Full took Integration, and E2E
    # Full waited 242 s with a slot free because a VM was keyed to it.
    run = _run()
    heavy = "pinpoint-run-100-l"
    jobs = [
        _job([heavy], job_id=1, status="in_progress") | {"runner_name": "vm-a"},
        _job([heavy], job_id=2, status="queued"),
    ]
    supervisor.vms.clear()
    supervisor.vms["vm-a"] = _vm(100, heavy, "vm-a")
    try:
        assert [j["id"] for j in supervisor.unserved(run, jobs, [jobs[1]])] == [2]
    finally:
        supervisor.vms.clear()


def test_a_booting_vm_counts_toward_its_label_only():
    run = _run()
    light, heavy = "pinpoint-run-100", "pinpoint-run-100-l"
    queued = [_job([heavy], job_id=1), _job([light], job_id=2)]
    supervisor.vms.clear()
    supervisor.vms["vm-b"] = _vm(100, heavy, "vm-b")  # not on a job yet
    supervisor.vms["vm-c"] = _vm(999, light, "vm-c")  # another run's
    try:
        assert [j["id"] for j in supervisor.unserved(run, queued, queued)] == [2]
    finally:
        supervisor.vms.clear()


def test_pr_runs_may_use_every_vm_by_default():
    # One run at a time: a PR run is admitted only while Bazzite is idle.
    assert supervisor.PR_VMS == supervisor.MAX_VMS


def test_pr_vm_cap_leaves_room_for_the_merge_queue(monkeypatch):
    monkeypatch.setattr(supervisor, "MAX_VMS", 5)
    monkeypatch.setattr(supervisor, "PR_VMS", 3)
    pr = _run(run_id=1)
    queue = _run(run_id=2, event="merge_group", branch="gh-readonly-queue/main/pr-9-a")
    pr_jobs = [_job(["pinpoint-run-1-l"], job_id=i) for i in (10, 11, 12, 13, 14)]
    queue_jobs = [_job(["pinpoint-run-2-l"], job_id=i) for i in (20, 21)]
    monkeypatch.setattr(
        supervisor, "run_jobs", lambda _full: [(pr, pr_jobs), (queue, queue_jobs)]
    )
    monkeypatch.setattr(supervisor, "vms", {})
    monkeypatch.setattr(supervisor, "log", lambda _msg: None)

    def spawn(run, job):
        name = f"vm-{job['id']}"
        supervisor.vms[name] = _vm(run["id"], job["labels"][0], name, run is queue)

    monkeypatch.setattr(supervisor, "spawn", spawn)
    supervisor.serve_once(full=False)
    assert supervisor.pr_vms() == supervisor.PR_VMS
    assert len(supervisor.vms) == supervisor.PR_VMS + 2
    # With the PR run holding its share, a later merge-queue job still fits.
    assert len(supervisor.vms) <= supervisor.MAX_VMS


def test_a_job_with_a_foreign_label_cancels_its_run(monkeypatch):
    run = _run()
    jobs = [_job(["pinpoint-run-100"], job_id=1), _job(["pinpoint-run-999"], job_id=2)]
    monkeypatch.setattr(supervisor, "run_jobs", lambda _full: [(run, jobs)])
    monkeypatch.setattr(supervisor, "vms", {})
    monkeypatch.setattr(supervisor, "log", lambda _msg: None)
    cancelled = []
    monkeypatch.setattr(supervisor, "cancel", cancelled.append)
    monkeypatch.setattr(supervisor, "spawn", _raise(AssertionError("no spawn")))
    supervisor.serve_once(full=False)
    assert cancelled == [100]


class _ExitedVM:
    def poll(self):
        return 0

    def wait(self):
        return 0


def _dead_vm(tmp_path, monkeypatch, delete_ok):
    d = tmp_path / "job"
    d.mkdir()
    (d / "serial.log").write_text("runner console")
    monkeypatch.setattr(supervisor, "VM_LOGS", tmp_path / "vm-logs")
    monkeypatch.setattr(supervisor, "dead", {})
    monkeypatch.setattr(supervisor, "log", lambda _msg: None)
    monkeypatch.setattr(supervisor, "delete_runner", lambda _rid: delete_ok)
    monkeypatch.setattr(
        supervisor,
        "vms",
        {
            7: {
                "proc": _ExitedVM(),
                "dir": d,
                "runner_id": 55,
                "run_id": 100,
                "started": supervisor.time.time() - 20,
                "name": "bazzite-100-7-a",
            }
        },
    )


def test_vm_that_exits_with_its_job_still_assigned_is_recorded(monkeypatch, tmp_path):
    _dead_vm(tmp_path, monkeypatch, delete_ok=False)
    supervisor.reap()
    assert supervisor.vms == {}
    assert supervisor.dead["bazzite-100-7-a"]["run_id"] == 100
    assert "runner console" in (supervisor.VM_LOGS / "bazzite-100-7-a.log").read_text()


def test_saved_console_is_readable_by_froeht_and_carries_no_token(
    monkeypatch, tmp_path
):
    _dead_vm(tmp_path, monkeypatch, delete_ok=False)
    token = "A" * 200
    (supervisor.vms[7]["dir"] / "serial.log").write_text(f"before {token} after")
    old = supervisor.os.umask(0o077)  # the unit's UMask=
    try:
        supervisor.reap()
    finally:
        supervisor.os.umask(old)
    saved = supervisor.VM_LOGS / "bazzite-100-7-a.log"
    assert "before [redacted] after" in saved.read_text()
    assert "A" * 120 not in saved.read_text()
    assert saved.stat().st_mode & 0o777 == 0o640
    assert supervisor.VM_LOGS.stat().st_mode & 0o7777 == 0o2750


def test_service_can_write_the_log_directory():
    unit = (RUNNER_DIR / "gh-runner.service").read_text().splitlines()
    assert "ReadWritePaths=/var/log/ghrunner" in unit


def test_vm_that_finished_its_job_is_not_recorded(monkeypatch, tmp_path):
    _dead_vm(tmp_path, monkeypatch, delete_ok=True)
    supervisor.vms[7]["started"] -= 600  # a normal-length job
    supervisor.reap()
    assert supervisor.dead == {}
    assert not supervisor.VM_LOGS.exists()


@pytest.mark.parametrize(
    ("event", "branch", "reran"),
    [
        ("pull_request", "feat/x", True),
        ("merge_group", "gh-readonly-queue/main/pr-1-abc", False),
    ],
)
def test_run_stuck_on_a_dead_vm_is_cancelled(monkeypatch, event, branch, reran):
    name = "bazzite-100-7-a"
    now = supervisor.time.time()
    monkeypatch.setattr(
        supervisor,
        "dead",
        {name: {"run_id": 100, "runner_id": 55, "since": now - 60, "next": now - 1}},
    )
    monkeypatch.setattr(supervisor, "rerun_when_done", set())
    monkeypatch.setattr(supervisor, "log", lambda _msg: None)
    monkeypatch.setattr(supervisor, "delete_runner", lambda _rid: False)
    monkeypatch.setattr(supervisor, "run_completed", lambda _rid: True)
    calls = []

    def api(method, path, _body=None):
        calls.append((method, path))
        if path.endswith("/jobs?per_page=100"):
            return {"jobs": [{"status": "in_progress", "runner_name": name}]}
        if method == "GET":
            return _run(event=event, branch=branch)
        return {}

    monkeypatch.setattr(supervisor, "api", api)
    supervisor.recover_dead()
    assert ("POST", f"/repos/{supervisor.FULL}/actions/runs/100/force-cancel") in calls
    rerun = ("POST", f"/repos/{supervisor.FULL}/actions/runs/100/rerun-failed-jobs")
    assert (rerun in calls) is reran


class _RunningVM:
    def __init__(self):
        self.code = None

    def poll(self):
        return self.code

    def kill(self):
        self.code = -9

    def wait(self):
        return self.code


def test_vm_killed_at_its_timeout_with_the_job_still_assigned_is_recovered(
    monkeypatch, tmp_path
):
    _dead_vm(tmp_path, monkeypatch, delete_ok=False)
    supervisor.vms[7]["proc"] = _RunningVM()
    supervisor.vms[7]["started"] -= supervisor.JOB_TIMEOUT_S
    monkeypatch.setattr(supervisor, "idle_and_unneeded", lambda _vm: False)
    supervisor.reap()
    assert "bazzite-100-7-a" in supervisor.dead


def test_vm_killed_as_an_orphan_is_not_treated_as_dead(monkeypatch, tmp_path):
    _dead_vm(tmp_path, monkeypatch, delete_ok=False)
    supervisor.vms[7]["proc"] = _RunningVM()
    supervisor.vms[7]["started"] -= 120
    monkeypatch.setattr(supervisor, "idle_and_unneeded", lambda _vm: True)
    supervisor.reap()
    assert supervisor.dead == {}


@pytest.mark.parametrize(
    ("exc", "freed"),
    [
        (watchdog.urllib.error.HTTPError("u", 404, "gone", None, None), True),
        (watchdog.urllib.error.HTTPError("u", 422, "busy", None, None), False),
        (watchdog.urllib.error.HTTPError("u", 502, "bad gateway", None, None), False),
        (watchdog.urllib.error.URLError("reset"), False),
    ],
)
def test_only_a_missing_runner_counts_as_freed(monkeypatch, exc, freed):
    monkeypatch.setattr(supervisor, "api", _raise(exc))
    monkeypatch.setattr(supervisor, "log", lambda _msg: None)
    assert supervisor.delete_runner(55) is freed


def test_one_failing_dead_runner_does_not_starve_the_rest(monkeypatch):
    now = supervisor.time.time()
    entry = {"run_id": 100, "runner_id": 55, "since": now - 60, "next": now - 1}
    monkeypatch.setattr(supervisor, "dead", {"a": dict(entry), "b": dict(entry)})
    monkeypatch.setattr(supervisor, "rerun_when_done", {200, 300})
    monkeypatch.setattr(supervisor, "log", lambda _msg: None)
    tried = []

    def recover_one(name, _info):
        tried.append(name)
        raise supervisor.urllib.error.URLError("reset")

    monkeypatch.setattr(supervisor, "recover_one", recover_one)
    monkeypatch.setattr(supervisor, "run_completed", lambda _rid: True)

    def api(_method, path, _body=None):
        if "/200/" in path:
            raise supervisor.urllib.error.HTTPError("u", 422, "no", None, None)
        return {}

    monkeypatch.setattr(supervisor, "api", api)
    supervisor.recover_dead()
    assert tried == ["a", "b"]
    assert supervisor.rerun_when_done == set()  # 422 gives up, 300 re-ran


def test_dead_runner_released_by_github_is_dropped(monkeypatch):
    now = supervisor.time.time()
    monkeypatch.setattr(
        supervisor,
        "dead",
        {"x": {"run_id": 100, "runner_id": 55, "since": now - 60, "next": now - 1}},
    )
    monkeypatch.setattr(supervisor, "delete_runner", lambda _rid: True)
    monkeypatch.setattr(supervisor, "api", _raise(AssertionError("no API call")))
    supervisor.recover_dead()
    assert supervisor.dead == {}


# --- Guest UDP source ports (PP-itvwi) --------------------------------------


def test_vm_slots_get_disjoint_ephemeral_ranges():
    ranges = [supervisor.port_range(i) for i in range(supervisor.MAX_VMS)]
    for (low, high), (next_low, _) in zip(ranges, ranges[1:]):
        assert low < high < next_low
    assert ranges[0][0] == supervisor.EPHEMERAL[0]
    assert ranges[-1][1] <= supervisor.EPHEMERAL[1]


def test_host_udp_ports_reads_both_tables(tmp_path):
    header = "  sl  local_address rem_address   st tx_queue rx_queue\n"
    udp = tmp_path / "udp"
    udp.write_text(header + "   0: 00000000:A2A9 00000000:0000 07 00000000:00000000\n")
    udp6 = tmp_path / "udp6"
    udp6.write_text(
        header
        + "   0: 00000000000000000000000000000000:14E9 00000000000000000000000000000000:0000 07\n"
    )
    missing = tmp_path / "missing"
    assert supervisor.host_udp_ports((udp, udp6, missing)) == {41641, 5353}


def test_tailscale_port_is_reserved_in_the_slot_that_holds_it():
    for slot in range(supervisor.MAX_VMS):
        low, high = supervisor.port_range(slot)
        reserved = supervisor.reserved_ports(low, high, {53, 50000})
        assert ("41641" in reserved.split(",")) is (low <= 41641 <= high)
        assert "53" not in reserved.split(",")  # outside every guest range


def test_user_data_sets_the_guest_port_range_before_the_runner_starts():
    doc = yaml.safe_load(supervisor.user_data("JIT", (38414, 44059), "40000,41641"))
    assert doc["bootcmd"] == [
        ["sysctl", "-w", "net.ipv4.ip_local_port_range=38414 44059"],
        ["sysctl", "-w", "net.ipv4.ip_local_reserved_ports=40000,41641"],
    ]
    assert doc["write_files"][0]["content"] == "JIT"


def test_runner_writes_to_the_second_serial_port():
    # The login prompt that starts on ttyS0 late in boot cuts off writers there.
    runcmd = yaml.safe_load(supervisor.user_data("JIT"))["runcmd"][0][2]
    assert "> /dev/ttyS1 2>&1" in runcmd
    assert "ttyS0" not in runcmd


def test_saved_console_holds_the_runner_output_first(monkeypatch, tmp_path):
    _dead_vm(tmp_path, monkeypatch, delete_ok=False)
    (supervisor.vms[7]["dir"] / "runner.log").write_text("Listening for Jobs")
    supervisor.reap()
    saved = (supervisor.VM_LOGS / "bazzite-100-7-a.log").read_text()
    assert saved.index("Listening for Jobs") < saved.index("runner console")


def test_free_slot_takes_the_lowest_unused(monkeypatch):
    monkeypatch.setattr(supervisor, "vms", {1: {"slot": 0}, 2: {"slot": 2}})
    assert supervisor.free_slot() == 1


def test_heavy_label_gets_the_large_vm():
    assert supervisor.size_for("pinpoint-run-100-l") == supervisor.HEAVY
    assert supervisor.size_for("pinpoint-run-100") == supervisor.LIGHT


def test_merge_queue_jobs_are_served_before_pr_jobs():
    pr = _run(run_id=1, created="2026-11-22T22:00:00Z")
    queue = _run(
        run_id=2,
        event="merge_group",
        branch="gh-readonly-queue/main/pr-1-abc",
        created="2026-11-22T22:30:00Z",
    )
    order = supervisor.serve_order(
        [(pr, _job(["pinpoint-run-1"])), (queue, _job(["pinpoint-run-2"]))]
    )
    assert [run["id"] for run, _ in order] == [2, 1]


# --- Watchdog -------------------------------------------------------------


def test_heartbeat_reads_both_live_lease_forms_and_ignores_off():
    assert watchdog.heartbeat(supervisor.lease_value(NOW)) == NOW
    assert watchdog.heartbeat(supervisor.busy_value(NOW)) == NOW
    assert watchdog.heartbeat("0") is None
    assert watchdog.heartbeat("garbage") is None


def test_stranded_needs_a_dead_supervisor_or_a_long_wait():
    job = _job(
        ["pinpoint-run-100-l"], created=(NOW - timedelta(minutes=3)).strftime(TS)
    )
    assert watchdog.stranded(job, NOW, supervisor_dead=True)
    assert not watchdog.stranded(job, NOW, supervisor_dead=False)
    old = _job(["pinpoint-run-100"], created=(NOW - timedelta(minutes=31)).strftime(TS))
    assert watchdog.stranded(old, NOW, supervisor_dead=False)
    hosted = _job(["ubuntu-latest"], created=(NOW - timedelta(hours=1)).strftime(TS))
    assert not watchdog.stranded(hosted, NOW, supervisor_dead=True)


def test_queue_pr_number_from_merge_queue_branch():
    assert (
        watchdog.queue_pr("gh-readonly-queue/main/pr-2629-583ef9eba2c00fef") == "2629"
    )
    assert watchdog.queue_pr("feature/x") is None


# --- Workflows ------------------------------------------------------------


def _ci_jobs():
    return yaml.safe_load(CI.read_text())["jobs"]


HEAVY_JOBS = {"static", "test-integration", "test-e2e"}
# Short jobs stay hosted: a VM's boot wait is longer than they save on Bazzite.
HOSTED_JOBS = {"changes", "linters", "ci-gate"}


@pytest.mark.parametrize("job", sorted(HEAVY_JOBS))
def test_ci_job_routes_by_lease_and_fails_over(job):
    runs_on = " ".join(_ci_jobs()[job]["runs-on"].split())
    assert runs_on.startswith("${{ github.run_attempt == 1 "), (
        "re-runs must go to ubuntu-latest"
    )
    assert (
        "vars.BAZZITE_LEASE > github.event.merge_group.head_commit.timestamp" in runs_on
    )
    assert "vars.BAZZITE_PR_LEASE > github.event.pull_request.updated_at" in runs_on
    # The PR branch must apply the supervisor's actor check, or the supervisor
    # cancels a run ci.yml sent it.
    assert "github.actor == 'timothyfroehlich'" in runs_on
    assert "github.triggering_actor == 'timothyfroehlich'" in runs_on
    # The lease is UTC; an offset event time would compare wrongly as a string.
    assert "endsWith(github.event.merge_group.head_commit.timestamp, 'Z')" in runs_on
    assert (
        "github.event.pull_request.head.repo.full_name == github.repository" in runs_on
    )
    assert runs_on.endswith("|| 'ubuntu-latest' }}")
    assert "format('pinpoint-run-{0}-l', github.run_id)" in runs_on


def test_every_routed_ci_job_uses_the_same_expression():
    jobs = _ci_jobs()
    shapes = {" ".join(jobs[name]["runs-on"].split()) for name in HEAVY_JOBS}
    assert len(shapes) == 1


@pytest.mark.parametrize("job", sorted(HOSTED_JOBS))
def test_short_and_push_only_jobs_stay_hosted(job):
    assert _ci_jobs()[job]["runs-on"] == "ubuntu-latest"


def test_every_ci_job_is_either_routed_or_hosted():
    assert set(_ci_jobs()) == HEAVY_JOBS | HOSTED_JOBS


def test_watchdog_skips_while_bazzite_is_off_and_runs_hosted():
    job = yaml.safe_load(WATCHDOG_WORKFLOW.read_text())["jobs"]["watchdog"]
    assert "vars.BAZZITE_LEASE != '0'" in job["if"]
    assert job["runs-on"] == "ubuntu-latest"


def _raise(exc):
    def fail(*_args, **_kwargs):
        raise exc

    return fail


@pytest.mark.parametrize(
    ("exc", "done"),
    [
        (watchdog.urllib.error.HTTPError("u", 404, "gone", None, None), True),
        (watchdog.urllib.error.HTTPError("u", 502, "bad gateway", None, None), False),
        (watchdog.urllib.error.HTTPError("u", 429, "rate limited", None, None), False),
        (watchdog.urllib.error.URLError("network down"), False),
        (TimeoutError("timed out"), False),
    ],
)
def test_watchdog_treats_only_a_missing_run_as_completed(monkeypatch, exc, done):
    monkeypatch.setattr(watchdog, "api", _raise(exc))
    assert watchdog.completed(1) is done


def test_watchdog_api_errors_do_not_escape(monkeypatch):
    monkeypatch.setattr(
        watchdog, "api", _raise(watchdog.urllib.error.URLError("reset"))
    )
    watchdog.try_api("POST", "/actions/runs/1/cancel")


@pytest.mark.parametrize(
    "exc",
    [
        watchdog.urllib.error.HTTPError("u", 404, "Not Found", None, None),
        watchdog.urllib.error.URLError("network down"),
    ],
)
def test_a_github_error_at_startup_does_not_stop_the_supervisor(
    monkeypatch, tmp_path, exc
):
    # 2026-12-05: a 404 listing runners during the org rename made it exit.
    monkeypatch.setattr(supervisor, "JOBS", tmp_path / "jobs")
    monkeypatch.setattr(supervisor, "api", _raise(exc))
    monkeypatch.setattr(supervisor, "log", lambda _msg: None)
    supervisor.cleanup_stale()
    assert supervisor.JOBS.is_dir()


def test_the_service_restarts_after_a_crash_but_not_after_a_clean_stop():
    unit = (RUNNER_DIR / "gh-runner.service").read_text().splitlines()
    assert "Restart=on-failure" in unit
    assert "RestartPreventExitStatus=2" in unit  # no VM image: restarting can't help


def test_a_start_while_switched_off_is_a_clean_exit(monkeypatch, tmp_path):
    golden = tmp_path / "golden.qcow2"
    golden.touch()
    drain = tmp_path / "drain"
    drain.touch()
    monkeypatch.setattr(supervisor, "GOLDEN", golden)
    monkeypatch.setattr(supervisor, "DRAIN_FLAG", drain)
    monkeypatch.setattr(supervisor, "log", lambda _msg: None)
    monkeypatch.setattr(supervisor.signal, "signal", lambda *_a: None)
    monkeypatch.setattr(supervisor.os, "umask", lambda _m: 0)
    assert supervisor.main() == 0
    drain.unlink()
    golden.unlink()
    assert supervisor.main() == 2


def test_image_downloads_the_supabase_images_ci_starts():
    # The image warms Docker with the same `supabase start -x` CI runs, so a
    # service CI starts is never missing from it and one CI skips is never added.
    action = (
        ROOT / ".github" / "actions" / "setup-supabase" / "action.yml"
    ).read_text()
    template = (RUNNER_DIR / "golden-user-data.yaml.tmpl").read_text()
    ci_exclude = action.split('exclude="', 1)[1].split('"', 1)[0]
    image_exclude = template.split("supabase start -x ", 1)[1].split()[0]
    assert sorted(image_exclude.split(",")) == sorted(ci_exclude.split(","))
    assert "@SUPABASE_VERSION@" in template
