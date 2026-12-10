#!/usr/bin/env python3
"""Bazzite control service: live usage page and the game-mode switch (PP-4k0).

Runs on Bazzite as froeht (systemd user unit ci-control.service) and listens
only on Bazzite's Tailscale address. Three loops share one process:

- sampler: every 10 s, CPU and memory split by cgroup into the CI runner,
  crabbox (rootless Docker and its SSH sessions), desktop and other.
- game watcher: reads Steam's gameprocess_log.txt, switches game mode on when a
  game starts and off after a spell with none, and finishes a wind-down.
- HTTP: the page, the usage CSV, the state, the switch and the ignore list.

Switching game mode on starts a wind-down: Bazzite takes no new work at once
(both CI leases withdrawn, so new runs go to GitHub; crabbox-slot and ci-runner
refuse, since they check the flag file), work already running gets until the
deadline, and then the CI runner and rootless Docker (crabbox's Supabase stacks
and any remote dev stacks) are stopped. "End everything now" skips the wait.
Switching it off starts them again. A VM image build (image_update.py) stops
at once: the next daily check builds instead.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HOME = Path.home()
STATE = Path(os.environ.get("CI_CONTROL_STATE", HOME / ".local/state/bazzite-ci"))
# Present while game mode is on: JSON {since, reason, deadline, stopped}.
FLAG = STATE / "game-mode"
OVERRIDE = STATE / "game-override"  # switched off by hand while a game ran
IGNORED = STATE / "ignored-apps.json"  # Steam apps that are not games (Discord)
USAGE = STATE / "usage.csv"
HERE = Path(__file__).resolve().parent
PAGE = HERE / "control.html"
PORT = int(os.environ.get("CI_CONTROL_PORT", "8099"))
STEAM = Path(os.environ.get("CI_CONTROL_STEAM", HOME / ".local/share/Steam"))
STEAM_LOG = STEAM / "logs/gameprocess_log.txt"
WIND_DOWN_MIN = float(os.environ.get("CI_CONTROL_WIND_DOWN_MIN", "5"))
# Minutes with no game running before game mode switches itself off; 0 = never.
AUTO_OFF_MIN = float(os.environ.get("CI_CONTROL_AUTO_OFF_MIN", "15"))
# The daily image check, and `ci-runner image` (run as a transient unit).
IMAGE_BUILDS = ("ci-image.service", "ci-image-manual.service")
IMAGE_STAMP = Path(
    os.environ.get("GH_RUNNER_STAMP", "/var/lib/ghrunner-images/golden.json")
)
IMAGE_RESULT = STATE / "image-update.json"
DRAIN_FLAG = Path(os.environ.get("GH_RUNNER_APP_DIR", "/etc/ghrunner/app")) / "drain"
CG = Path("/sys/fs/cgroup")
USER_SLICE = CG / "user.slice/user-1000.slice"
MGR = USER_SLICE / "user@1000.service"
KEEP_DAYS = 7
SAMPLE_EVERY = 10
HEADER = (
    "ts,host_cpu,host_mem_mib,mem_total_mib,runner_cpu,runner_mem_mib,"
    "crabbox_cpu,crabbox_mem_mib,desktop_cpu,desktop_mem_mib,other_cpu,vms,load1\n"
)

mode_lock = threading.Lock()  # one game-mode change at a time
csv_lock = threading.Lock()  # usage.csv appends, trims and reads


def log(msg: str) -> None:
    print(time.strftime("%H:%M:%S"), msg, flush=True)


# --- Steam: is a game running? -----------------------------------------------

ADD = re.compile(r"AppID (\d+) adding PID (\d+) as a tracked process")
GONE = re.compile(r"AppID (\d+) no longer tracking PID (\d+)")
REMOVED = re.compile(r"Remove (\d+) from running list")


def pid_alive(pid: str) -> bool:
    return Path(f"/proc/{pid}").exists()


def tracked_apps(lines, alive=pid_alive) -> dict[str, list[str]]:
    """AppID -> live tracked PIDs, from gameprocess_log lines.

    Steam logs each process it adds to an app and each one it stops tracking,
    then "Remove <appid> from running list" when the app ends. A crash or a
    reboot can leave adds with no remove, so an app counts only while one of
    its tracked PIDs still exists.
    """
    pids: dict[str, list[str]] = {}
    for line in lines:
        if m := ADD.search(line):
            pids.setdefault(m[1], []).append(m[2])
        elif m := GONE.search(line):
            if m[2] in pids.get(m[1], []):
                pids[m[1]].remove(m[2])
        elif m := REMOVED.search(line):
            pids.pop(m[1], None)
    return {
        app: live for app, ps in pids.items() if (live := [p for p in ps if alive(p)])
    }


_log_cache: dict = {"key": None, "lines": []}


def running_apps() -> dict[str, list[str]]:
    """Read the whole log: a game's "adding PID" lines can be far back after
    hours of play. It is reparsed only when its size or mtime changes; Steam
    starts a new one (gameprocess_log.previous.txt) when Steam itself starts,
    so a running game's lines are always in the current file."""
    try:
        st = STEAM_LOG.stat()
        key = (st.st_size, st.st_mtime_ns)
        if key != _log_cache["key"]:
            text = STEAM_LOG.read_bytes().decode("utf-8", "replace")
            _log_cache.update(key=key, lines=text.splitlines())
    except OSError:
        return {}
    return tracked_apps(_log_cache["lines"], alive=lambda pid: pid_alive(pid))


def ignored() -> set[str]:
    try:
        return set(json.loads(IGNORED.read_text()))
    except (OSError, ValueError):
        return set()


def set_ignored(app: str, ignore: bool) -> None:
    apps = ignored()
    apps = apps | {app} if ignore else apps - {app}
    IGNORED.write_text(json.dumps(sorted(apps)))


def running_games() -> set[str]:
    """Running Steam apps that count as games: everything not on the ignore list."""
    return set(running_apps()) - ignored()


def app_name(app: str, pids: list[str]) -> str:
    """A Steam game's name from its manifest; a non-Steam app's (Discord added
    to Steam) from one of its processes."""
    try:
        text = (STEAM / f"steamapps/appmanifest_{app}.acf").read_text(errors="replace")
        if m := re.search(r'"name"\s+"([^"]+)"', text):
            return m[1]
    except OSError:
        pass
    for pid in pids:
        try:
            exe = Path(f"/proc/{pid}/exe").resolve().name
            if exe and exe not in {"reaper", "pressure-vessel-wrap", "bash", "sh"}:
                return exe
        except OSError:
            continue
    return f"App {app}"


# --- Actions ------------------------------------------------------------------


def sh(*cmd: str) -> bool:
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=200)
    if r.returncode:
        log(f"{' '.join(cmd)}: exit {r.returncode}: {r.stderr.strip()[:200]}")
    return r.returncode == 0


def unit_active(unit: str, user: bool = False) -> bool:
    """Running or starting: a oneshot unit (ci-image) is "activating" until done."""
    cmd = ["systemctl", *(["--user"] if user else []), "is-active", unit]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=10)
    return r.stdout.strip() in ("active", "activating", "reloading")


def crabbox_busy() -> bool:
    """A crabbox job is running: it works in Tailscale SSH sessions (session-c*)."""
    return any(USER_SLICE.glob("session-c*.scope"))


def read_json(path: Path) -> dict | None:
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return None


def game_mode() -> dict | None:
    return read_json(FLAG)


def record_image_stop(now: float) -> None:
    """The stopped build cannot record its own end (image_update.py)."""
    tmp = IMAGE_RESULT.with_suffix(".tmp")
    tmp.write_text(
        json.dumps(
            {"checked": now, "result": "stopped: game mode", "detail": ["game mode"]}
        )
    )
    tmp.replace(IMAGE_RESULT)


def write_flag(gm: dict) -> None:
    tmp = FLAG.with_suffix(".tmp")
    tmp.write_text(json.dumps(gm))
    tmp.replace(FLAG)


def start_game_mode(
    reason: str, now: float, at_once: bool = False, trigger: str = "manual"
) -> None:
    """Take no new work at once; stop what is running at the deadline, or now.

    The flag records what was running before, so switching off restores that
    and not more: a runner Tim had switched off with `ci-runner off` stays off.
    """
    with mode_lock:
        gm = game_mode()
        if not gm:
            runner_on = unit_active("gh-runner.service") and not DRAIN_FLAG.exists()
            gm = {
                "since": now,
                "reason": reason,
                "trigger": trigger,  # "steam" or "manual"
                "saw_game": trigger == "steam",
                "deadline": now + WIND_DOWN_MIN * 60,
                "stopped": False,
                "restore": {
                    "runner": runner_on,
                    "docker": unit_active("docker.service", user=True),
                },
            }
            write_flag(gm)  # crabbox-slot and ci-runner refuse from here on
            log(
                f"game mode on ({reason}); winding down until {time.strftime('%H:%M', time.localtime(gm['deadline']))}"
            )
            for unit in IMAGE_BUILDS:
                # A VM image build is not anyone's work in progress: stop it now
                # and let the next daily check build instead (image_update.py).
                if unit_active(unit, user=True):
                    sh("systemctl", "--user", "stop", unit)
                    record_image_stop(now)
            if unit_active("gh-runner.service"):
                # The supervisor withdraws both leases on its next poll and lets
                # the runs already here go on; it exits once they finish.
                try:
                    DRAIN_FLAG.touch()
                except OSError as err:
                    log(f"drain flag: {err}")
        if at_once and not gm["stopped"]:
            gm["deadline"] = now
            write_flag(gm)
    finish_wind_down(now)


def finish_wind_down(now: float) -> None:
    """Stop the runner and Docker once nothing is left or the deadline passed."""
    with mode_lock:
        gm = game_mode()
        if not gm or gm["stopped"]:
            return
        late = now >= gm["deadline"]
        runner_up = unit_active("gh-runner.service")
        if runner_up and late:
            # The supervisor cancels what is left; PR runs are re-run on
            # GitHub-hosted runners, and a merge-queue PR leaves the queue.
            sh("systemctl", "stop", "gh-runner.service")
            runner_up = False
        if late or not crabbox_busy():
            if unit_active("docker.service", user=True):
                sh("systemctl", "--user", "stop", "docker.service")
            docker_up = False
        else:
            docker_up = True
        if not runner_up and not docker_up:
            gm["stopped"] = True
            write_flag(gm)
            log("game mode: everything stopped")


def end_game_mode(reason: str) -> None:
    """Bring back what was running before game mode, and only that."""
    with mode_lock:
        gm = game_mode() or {}
        restore = gm.get("restore", {"runner": True, "docker": True})
        log(f"game mode off ({reason})")
        if restore["docker"]:
            sh("systemctl", "--user", "start", "docker.service")
        if restore["runner"]:
            # A supervisor still draining stops draining when the flag goes,
            # and reopens its leases on its next poll.
            DRAIN_FLAG.unlink(missing_ok=True)
            if not unit_active("gh-runner.service"):
                sh("systemctl", "start", "gh-runner.service")
        FLAG.unlink(missing_ok=True)


def state() -> dict:
    apps = running_apps()
    skip = ignored()
    return {
        "game_mode": game_mode(),
        "apps": [
            {"id": a, "name": app_name(a, p), "ignored": a in skip}
            for a, p in sorted(apps.items())
        ],
        "runner": {
            "active": unit_active("gh-runner.service"),
            "draining": DRAIN_FLAG.exists(),
        },
        "docker": {"active": unit_active("docker.service", user=True)},
        "crabbox_busy": crabbox_busy(),
        "image": {
            "stamp": read_json(IMAGE_STAMP),
            "update": read_json(IMAGE_RESULT),
            "building": any(unit_active(u, user=True) for u in IMAGE_BUILDS),
        },
        "wind_down_min": WIND_DOWN_MIN,
        "auto_off_min": AUTO_OFF_MIN,
        "now": time.time(),
    }


def game_tick(idle_since: float | None, now: float) -> float | None:
    """One look at Steam and the wind-down. Returns when the last game ended."""
    finish_wind_down(now)
    games = running_games()
    if games:
        gm = game_mode()
        if not gm and not OVERRIDE.exists():
            names = ", ".join(
                app_name(a, running_apps().get(a, [])) for a in sorted(games)
            )
            start_game_mode(names, now, trigger="steam")
        elif gm and not gm.get("saw_game"):
            with mode_lock:
                # Re-read under the lock: a switch-off since the read above
                # removed the flag, and writing the old copy would revive it.
                current = game_mode()
                if current and not current.get("saw_game"):
                    current["saw_game"] = True
                    write_flag(current)
        return None
    OVERRIDE.unlink(missing_ok=True)  # the game it was switched off for has ended
    gm = game_mode()
    # Switched on by hand with no Steam game (a non-Steam game, a long job):
    # stay on until switched off, unless a Steam game has run since.
    if not gm or AUTO_OFF_MIN <= 0 or not gm.get("saw_game"):
        return None
    idle_since = idle_since or now
    if now - idle_since >= AUTO_OFF_MIN * 60:
        end_game_mode(f"no game for {AUTO_OFF_MIN:g} min")
        return None
    return idle_since


def watch_games() -> None:
    idle_since = None
    while True:
        try:
            idle_since = game_tick(idle_since, time.time())
        except Exception as err:  # noqa: BLE001 - keep watching
            log(f"game watcher: {err}")
        time.sleep(10)


# --- Sampler ------------------------------------------------------------------

NCPU = os.cpu_count() or 1


def read_int(p: Path, key: str | None = None) -> int:
    try:
        text = p.read_text()
    except OSError:
        return 0
    if key is None:
        return int(text.split()[0])
    for line in text.splitlines():
        k, _, v = line.partition(" ")
        if k == key:
            return int(v)
    return 0


def usage(paths) -> tuple[int, int]:
    return (
        sum(read_int(p / "cpu.stat", "usage_usec") for p in paths),
        sum(read_int(p / "memory.stat", "anon") for p in paths),
    )


def groups() -> dict[str, list[Path]]:
    docker = MGR / "app.slice/docker.service"
    crabbox = [docker, *sorted((MGR / "user.slice").glob("docker-*.scope"))]
    crabbox += sorted(USER_SLICE.glob("session-c*.scope"))
    return {
        "runner": [CG / "system.slice/gh-runner.service"],
        "crabbox": crabbox,
        "desktop": [MGR / "app.slice"],
        "docker": [docker],  # subtracted from desktop
    }


def host() -> tuple[int, int, int, int]:
    ticks = [int(x) for x in Path("/proc/stat").read_text().split("\n")[0].split()[1:]]
    info = {
        line.split(":")[0]: int(line.split()[1])
        for line in Path("/proc/meminfo").read_text().splitlines()
    }
    return (
        sum(ticks),
        ticks[3] + ticks[4],
        (info["MemTotal"] - info["MemAvailable"]) // 1024,
        info["MemTotal"] // 1024,
    )


def vm_count() -> int:
    n = 0
    for p in Path("/proc").iterdir():
        if p.name.isdigit():
            try:
                n += (p / "comm").read_text().startswith("qemu-system")
            except OSError:
                pass
    return n


def trim(path: Path, keep_s: float) -> None:
    """Drop rows older than keep_s; run about once an hour."""
    cutoff = time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(time.time() - keep_s))
    lines = path.read_text().splitlines(keepends=True)
    kept = [line for line in lines[1:] if line[:19] >= cutoff]
    if len(kept) < len(lines) - 1:
        tmp = path.with_suffix(".tmp")
        tmp.write_text(HEADER + "".join(kept))
        tmp.replace(path)


def sample() -> None:
    if not USAGE.exists():
        USAGE.write_text(HEADER)
    prev = None
    n = 0
    while True:
        try:
            g = groups()
            now = time.monotonic()
            tot, idle, used, total = host()
            u = {k: usage(v) for k, v in g.items()}
            dk = u.pop("docker")
            u["desktop"] = (u["desktop"][0] - dk[0], u["desktop"][1] - dk[1])
            if prev:
                pnow, ptot, pidle, pu = prev
                wall = (now - pnow) * 1e6 * NCPU
                busy = 100 * (1 - (idle - pidle) / max(1, tot - ptot))
                pct = {k: max(0.0, 100 * (u[k][0] - pu[k][0]) / wall) for k in u}
                other = max(0.0, busy - sum(pct.values()))
                load1 = Path("/proc/loadavg").read_text().split()[0]
                row = (
                    f"{time.strftime('%Y-%m-%dT%H:%M:%S%z')},{busy:.1f},{used},{total},"
                    f"{pct['runner']:.1f},{u['runner'][1] >> 20},"
                    f"{pct['crabbox']:.1f},{u['crabbox'][1] >> 20},"
                    f"{pct['desktop']:.1f},{u['desktop'][1] >> 20},"
                    f"{other:.1f},{vm_count()},{load1}\n"
                )
                with csv_lock, USAGE.open("a") as f:
                    f.write(row)
            prev = (now, tot, idle, u)
            n += 1
            if n % 360 == 0:
                with csv_lock:
                    trim(USAGE, KEEP_DAYS * 86400)
        except Exception as err:  # noqa: BLE001 - keep sampling
            log(f"sampler: {err}")
        time.sleep(SAMPLE_EVERY)


MAX_ROWS = 1200  # rows a chart needs; longer windows are bucketed to this
ROW_BYTES = 120  # generous bytes per row, to size a read from the end


def downsample(rows: list[str], limit: int = MAX_ROWS) -> list[str]:
    """At most `limit` rows: each bucket of consecutive samples becomes one row
    with its first time and each column's largest value, so peaks survive."""
    if len(rows) <= limit:
        return rows
    size = -(-len(rows) // limit)  # ceiling division
    out = []
    for i in range(0, len(rows), size):
        cols = [r.rstrip("\n").split(",") for r in rows[i : i + size]]
        peak = [cols[0][0]] + [
            f"{max(float(c[j]) for c in cols):g}" for j in range(1, len(cols[0]))
        ]
        out.append(",".join(peak) + "\n")
    return out


def usage_since(hours: float) -> str:
    """Rows from the last `hours`, read from the end of the file (rows are in
    time order, appends are whole lines, and a trim replaces the file in one
    rename, so no lock is needed), bucketed to at most MAX_ROWS."""
    cutoff = time.strftime(
        "%Y-%m-%dT%H:%M:%S", time.localtime(time.time() - hours * 3600)
    )
    want = int(hours * 3600 / SAMPLE_EVERY * ROW_BYTES)
    try:
        with USAGE.open("rb") as f:
            f.seek(0, os.SEEK_END)
            start = max(0, f.tell() - want)
            f.seek(start)
            lines = f.read().decode("utf-8", "replace").splitlines(keepends=True)
        if start > 0:
            lines = lines[1:]  # the read began mid-row; drop the fragment
    except OSError:
        return HEADER
    width = HEADER.count(",") + 1
    rows = [
        line
        for line in lines
        if line[:19] >= cutoff
        and line.endswith("\n")
        and line.count(",") + 1 == width
        and line[0].isdigit()
    ]
    return HEADER + "".join(downsample(rows))


# --- HTTP ---------------------------------------------------------------------


def allowed_hosts(ip: str, names: list[str]) -> set[str]:
    return {f"{h}:{PORT}" for h in [ip, *names]}


def request_ok(method: str, headers, hosts: set[str]) -> str | None:
    """None if the request may proceed, else why not.

    Host must be one of Bazzite's own names, which defeats DNS rebinding. A
    write must carry X-Bazzite-Control, which a page on another site cannot
    send without a CORS preflight this server never answers, and any Origin it
    carries must be this server.
    """
    host = headers.get("Host", "")
    if host not in hosts:
        return f"host {host!r}"
    if method == "POST":
        if headers.get("X-Bazzite-Control") != "1":
            return "missing X-Bazzite-Control"
        origin = headers.get("Origin")
        if origin and origin not in {f"http://{h}" for h in hosts}:
            return f"origin {origin!r}"
    return None


class Handler(BaseHTTPRequestHandler):
    hosts: set[str] = set()

    def log_message(self, *_):  # quiet: the journal only needs actions
        pass

    def send(self, code: int, body: bytes, ctype: str) -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if why := request_ok("GET", self.headers, self.hosts):
            return self.send(403, why.encode(), "text/plain")
        path, _, query = self.path.partition("?")
        if path == "/":
            return self.send(200, PAGE.read_bytes(), "text/html; charset=utf-8")
        if path == "/api/state":
            return self.send(200, json.dumps(state()).encode(), "application/json")
        if path == "/usage.csv":
            m = re.search(r"hours=([0-9.]+)", query)
            try:
                hours = min(max(float(m[1]), 0.01), KEEP_DAYS * 24) if m else 1.0
            except ValueError:
                hours = 1.0
            return self.send(200, usage_since(hours).encode(), "text/csv")
        self.send(404, b"not found", "text/plain")

    def do_POST(self):
        """POST /api/game-mode {"on": bool, "now"?: bool} switches game mode;
        "now" skips the wind-down. POST /api/ignore {"app": id, "ignore": bool}
        marks a Steam app as not a game."""
        if why := request_ok("POST", self.headers, self.hosts):
            return self.send(403, why.encode(), "text/plain")
        try:
            length = int(self.headers.get("Content-Length", 0))
            if not 0 <= length <= 4096:
                return self.send(413, b"body too large", "text/plain")
            body = json.loads(self.rfile.read(length))
        except ValueError:
            return self.send(400, b"expected JSON", "text/plain")
        if not isinstance(body, dict):
            return self.send(400, b"expected a JSON object", "text/plain")
        if self.path == "/api/game-mode":
            on, now = body.get("on"), body.get("now", False)
            if not isinstance(on, bool) or not isinstance(now, bool):
                return self.send(
                    400,
                    b'expected {"on": true|false, "now"?: true|false}',
                    "text/plain",
                )
            if on:
                start_game_mode("switched on by hand", time.time(), at_once=now)
            else:
                if running_games():
                    OVERRIDE.touch()  # don't switch straight back on for this game
                end_game_mode("switched off by hand")
        elif self.path == "/api/ignore":
            app, ignore = body.get("app"), body.get("ignore")
            if not (
                isinstance(app, str) and app.isdigit() and isinstance(ignore, bool)
            ):
                return self.send(
                    400,
                    b'expected {"app": "<digits>", "ignore": true|false}',
                    "text/plain",
                )
            set_ignored(app, ignore)
        else:
            return self.send(404, b"not found", "text/plain")
        self.send(200, json.dumps(state()).encode(), "application/json")


def tailnet_identity() -> tuple[str, list[str]]:
    """Bazzite's Tailscale IPv4 address and names, waiting for tailscaled at boot."""
    for _ in range(120):
        r = subprocess.run(
            ["tailscale", "status", "--self", "--json"], capture_output=True, text=True
        )
        if r.returncode == 0:
            me = json.loads(r.stdout)["Self"]
            ips = [a for a in me.get("TailscaleIPs", []) if "." in a]
            if ips:
                dns = me.get("DNSName", "").rstrip(".")
                return ips[0], [n for n in {me.get("HostName", ""), dns} if n]
        time.sleep(5)
    sys.exit("no Tailscale address after 10 minutes")


def main() -> int:
    STATE.mkdir(parents=True, exist_ok=True)
    ip, names = tailnet_identity()
    Handler.hosts = allowed_hosts(ip, names)
    threading.Thread(target=sample, daemon=True).start()
    threading.Thread(target=watch_games, daemon=True).start()
    server = ThreadingHTTPServer((ip, PORT), Handler)
    log(
        f"serving http://{names[0] if names else ip}:{PORT} (bound to {ip}); wind-down: {WIND_DOWN_MIN:g} min, auto-off: {AUTO_OFF_MIN:g} min"
    )
    server.serve_forever()
    return 0


if __name__ == "__main__":
    sys.exit(main())
