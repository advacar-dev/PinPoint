#!/usr/bin/env python3
"""Keep the Bazzite runner's VM image current (PP-4k0).

Runs on Bazzite as froeht, once a day from the user timer ci-image.timer, and
from `ci-runner image` with --force. It compares the image's stamp
(golden.json, written by build-golden.sh) with what CI needs now:

- the Actions runner: GitHub's latest release. Just-in-time runners cannot
  update themselves, and GitHub stops sending jobs to releases that are too old.
- Playwright: main's pnpm-lock.yaml (the image has Chromium's system libraries).
- the Supabase CLI: main's mise.toml (the image has the Docker images it starts).

It rebuilds when any of them moved or the image is older than MAX_AGE_DAYS,
which picks up Ubuntu's security updates. A build takes about 10 minutes; VMs
already running keep the image they started from. In game mode it builds
nothing, and game mode stops a build already running (control.py), so the next
day's check picks it up.

The result goes to image-update.json in the control state directory, which the
control page shows.
"""

from __future__ import annotations

import fcntl
import json
import os
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

HOME = Path.home()
HERE = Path(__file__).resolve().parent
STATE = Path(os.environ.get("CI_CONTROL_STATE", HOME / ".local/state/bazzite-ci"))
FLAG = STATE / "game-mode"
RESULT = STATE / "image-update.json"
LOCK = STATE / "image-build.lock"  # one build at a time: the timer and ci-runner image
STAMP = Path(os.environ.get("GH_RUNNER_STAMP", "/var/lib/ghrunner-images/golden.json"))
MAX_AGE_DAYS = float(os.environ.get("CI_IMAGE_MAX_AGE_DAYS", "14"))
RAW = "https://raw.githubusercontent.com/advacar-dev/PinPoint/main/"
RUNNER_RELEASE = "https://api.github.com/repos/actions/runner/releases/latest"

# The root importer's entry, which is what CI installs; the first one in the file.
PLAYWRIGHT = re.compile(
    r"^ +'@playwright/test':\n +specifier: [^\n]*\n +version: ([0-9][^\s(]*)", re.M
)
SUPABASE = re.compile(r'^supabase = "([0-9][0-9.]*)"$', re.M)


def log(msg: str) -> None:
    print(msg, flush=True)


def fetch(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": "bazzite-ci-image"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return resp.read().decode()


def parse_versions(lockfile: str, mise_toml: str, release: str) -> dict[str, str]:
    playwright = PLAYWRIGHT.search(lockfile)
    supabase = SUPABASE.search(mise_toml)
    runner = json.loads(release).get("tag_name", "").removeprefix("v")
    if not playwright or not supabase or not runner:
        raise ValueError(
            f"versions not found: playwright={bool(playwright)} supabase={bool(supabase)} runner={runner!r}"
        )
    return {
        "runner": runner,
        "playwright": playwright.group(1),
        "supabase": supabase.group(1),
    }


def wanted() -> dict[str, str]:
    return parse_versions(
        fetch(RAW + "pnpm-lock.yaml"), fetch(RAW + "mise.toml"), fetch(RUNNER_RELEASE)
    )


def read_stamp() -> dict | None:
    try:
        return json.loads(STAMP.read_text())
    except (OSError, ValueError):
        return None


def reasons(stamp: dict | None, want: dict[str, str], now: float) -> list[str]:
    """Why the image needs a rebuild; empty when it is current."""
    if not stamp:
        return ["no stamp: built before versions were recorded"]
    out = [
        f"{key} {stamp.get(key)} -> {value}"
        for key, value in want.items()
        if stamp.get(key) != value
    ]
    age = (now - float(stamp.get("built", 0))) / 86400
    if age > MAX_AGE_DAYS:
        out.append(f"{age:.0f} days old")
    return out


def record(result: str, detail: list[str], now: float) -> None:
    STATE.mkdir(parents=True, exist_ok=True)
    tmp = RESULT.with_suffix(".tmp")
    tmp.write_text(json.dumps({"checked": now, "result": result, "detail": detail}))
    tmp.replace(RESULT)


def main(argv: list[str]) -> int:
    force = "--force" in argv
    now = time.time()
    if FLAG.exists():
        log("game mode is on: not building")
        record("skipped: game mode", [], now)
        return 0
    try:
        want = wanted()
    except (OSError, ValueError) as err:
        log(f"reading versions: {err}")
        record("failed", [f"reading versions: {err}"], now)
        return 1
    why = reasons(read_stamp(), want, now)
    if force:
        why = why or ["asked for"]
    if not why:
        log(f"image is current: {want}")
        record("current", [], now)
        return 0
    STATE.mkdir(parents=True, exist_ok=True)
    with LOCK.open("w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            log("another image build is running: leaving it to finish")
            return 0
        return build(why, want)


def build(why: list[str], want: dict[str, str]) -> int:
    now = time.time()
    log(f"rebuilding: {'; '.join(why)}")
    # Stays if the build is killed; control.py records game mode's stop itself.
    record("building", why, now)
    done = subprocess.run(
        [
            "bash",
            str(HERE / "build-golden.sh"),
            want["playwright"],
            want["supabase"],
            want["runner"],
        ],
        check=False,
    )
    if done.returncode:
        record("failed", [*why, f"build-golden.sh exit {done.returncode}"], now)
        return 1
    record("rebuilt", why, now)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
