"""Tests for the SessionStart weekly-chores nag hook.

The hook (`.claude/hooks/session-start-chores-nag.sh`) reads standing private
GitHub Issue `advacar-dev/pinpoint-ops#7` ("Weekly Chores") via
`gh issue view 7 --repo advacar-dev/pinpoint-ops --json body,state`, caches the
response for 6 hours at `${XDG_CACHE_HOME:-$HOME/.cache}/pinpoint/chores-nag.json`,
parses the `<!-- chores-state:start -->` block (`next_due` + `state`), and
injects a one-line nudge when `next_due` has passed.

All tests mock `gh` with a fake executable in a temp `PATH` and isolate cache
paths under `tmp_path` — zero live network calls.
"""

import datetime
import json
import os
import subprocess
import time
from pathlib import Path

import pytest

pytestmark = pytest.mark.integration

HOOK_PATH = (
    Path(__file__).parent.parent.parent / ".claude/hooks/session-start-chores-nag.sh"
)

STDIN = {"transcript_path": "/x/y/transcript.jsonl", "hook_event_name": "SessionStart"}


def _iso(dt: datetime.datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def _date(dt: datetime.datetime) -> str:
    return dt.strftime("%Y-%m-%d")


def _now() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


def _issue_payload(
    *,
    next_due: str | None = None,
    chores_state: str = "dormant",
    issue_state: str = "OPEN",
    include_block: bool = True,
) -> dict[str, str]:
    if not include_block:
        body = "Recurring weekly maintenance tracker without state block.\n"
    else:
        lines = ["<!-- chores-state:start -->"]
        if next_due is not None:
            lines.append(f"next_due: {next_due}")
        lines.append(f"state: {chores_state}")
        lines.append("<!-- chores-state:end -->")
        lines.append("")
        lines.append("Recurring weekly maintenance tracker for PinPoint.")
        body = "\n".join(lines)
    return {"body": body, "state": issue_state}


@pytest.fixture
def mock_gh(tmp_path: Path):
    """Install a fake `gh` on PATH that logs invocations and echoes canned JSON."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    payload_file = tmp_path / "gh_payload.json"
    calls_log = tmp_path / "gh_calls.log"
    cache_dir = tmp_path / "cache"

    gh_script = bin_dir / "gh"
    gh_script.write_text(
        f"""#!/usr/bin/env bash
printf '%s\\n' "$*" >> "{calls_log}"
if [[ -f "{payload_file}" ]]; then
  cat "{payload_file}"
  exit 0
fi
exit 1
""",
        encoding="utf-8",
    )
    gh_script.chmod(0o755)

    def set_issue(payload: dict[str, str]) -> None:
        payload_file.write_text(json.dumps(payload), encoding="utf-8")

    def call_count() -> int:
        if not calls_log.exists():
            return 0
        return len(calls_log.read_text(encoding="utf-8").splitlines())

    def calls() -> list[str]:
        if not calls_log.exists():
            return []
        return calls_log.read_text(encoding="utf-8").splitlines()

    return {
        "bin_dir": bin_dir,
        "cache_dir": cache_dir,
        "cache_file": cache_dir / "pinpoint" / "chores-nag.json",
        "calls": calls,
        "call_count": call_count,
        "payload_file": payload_file,
        "set_issue": set_issue,
    }


def run_hook(
    stdin_data: dict,
    mock_gh: dict,
    tmp_path: Path,
    extra_env: dict[str, str] | None = None,
) -> tuple[int, str, str]:
    env = os.environ.copy()
    fake_home = tmp_path / "fake_home"
    fake_home.mkdir(parents=True, exist_ok=True)
    env["HOME"] = str(fake_home)
    env["XDG_CACHE_HOME"] = str(mock_gh["cache_dir"])
    env["PATH"] = f"{mock_gh['bin_dir']}:{env['PATH']}"
    if extra_env:
        env.update(extra_env)

    process = subprocess.Popen(
        ["bash", str(HOOK_PATH)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=env,
        text=True,
    )
    stdout, stderr = process.communicate(input=json.dumps(stdin_data))
    return process.returncode, stdout, stderr


def test_overdue_emits_nag_and_queries_pinpoint_ops_issue_7(
    mock_gh: dict, tmp_path: Path
) -> None:
    mock_gh["set_issue"](
        _issue_payload(next_due=_iso(_now() - datetime.timedelta(days=3, hours=2)))
    )
    rc, out, err = run_hook(STDIN, mock_gh, tmp_path)
    assert rc == 0, err
    assert "🧹" in out
    assert "3 days overdue" in out
    assert 'say "let\'s do chores"' in out
    assert mock_gh["calls"]() == [
        "issue view 7 --repo advacar-dev/pinpoint-ops --json body,state"
    ]


def test_yyyy_mm_dd_date_format_parses_as_utc_midnight(
    mock_gh: dict, tmp_path: Path
) -> None:
    five_days_ago = _date(_now() - datetime.timedelta(days=5))
    mock_gh["set_issue"](_issue_payload(next_due=five_days_ago))
    rc, out, err = run_hook(STDIN, mock_gh, tmp_path)
    assert rc == 0, err
    assert "days overdue" in out


def test_overdue_one_day_is_singular(mock_gh: dict, tmp_path: Path) -> None:
    mock_gh["set_issue"](
        _issue_payload(next_due=_iso(_now() - datetime.timedelta(days=1, hours=5)))
    )
    rc, out, err = run_hook(STDIN, mock_gh, tmp_path)
    assert rc == 0, err
    assert "1 day overdue" in out
    assert "1 days" not in out


def test_due_today_when_less_than_a_day_over(mock_gh: dict, tmp_path: Path) -> None:
    mock_gh["set_issue"](
        _issue_payload(next_due=_iso(_now() - datetime.timedelta(hours=6)))
    )
    rc, out, err = run_hook(STDIN, mock_gh, tmp_path)
    assert rc == 0, err
    assert '🧹 Weekly chores are due today — say "let\'s do chores".' == out.strip()


def test_dormant_future_due_date_is_silent(mock_gh: dict, tmp_path: Path) -> None:
    mock_gh["set_issue"](
        _issue_payload(next_due=_iso(_now() + datetime.timedelta(days=4)))
    )
    rc, out, err = run_hook(STDIN, mock_gh, tmp_path)
    assert rc == 0, err
    assert out.strip() == ""


def test_missing_next_due_or_block_is_silent(mock_gh: dict, tmp_path: Path) -> None:
    mock_gh["set_issue"](_issue_payload(next_due=None))
    rc, out, err = run_hook(STDIN, mock_gh, tmp_path)
    assert rc == 0, err
    assert out.strip() == ""

    mock_gh["cache_file"].unlink(missing_ok=True)
    mock_gh["set_issue"](_issue_payload(include_block=False))
    rc2, out2, err2 = run_hook(STDIN, mock_gh, tmp_path)
    assert rc2 == 0, err2
    assert out2.strip() == ""


def test_in_progress_state_is_silent_when_overdue(
    mock_gh: dict, tmp_path: Path
) -> None:
    mock_gh["set_issue"](
        _issue_payload(
            next_due=_iso(_now() - datetime.timedelta(days=3)),
            chores_state="in_progress",
        )
    )
    rc, out, err = run_hook(STDIN, mock_gh, tmp_path)
    assert rc == 0, err
    assert out.strip() == ""


def test_closed_github_issue_is_silent(mock_gh: dict, tmp_path: Path) -> None:
    mock_gh["set_issue"](
        _issue_payload(
            next_due=_iso(_now() - datetime.timedelta(days=3)),
            issue_state="CLOSED",
        )
    )
    rc, out, err = run_hook(STDIN, mock_gh, tmp_path)
    assert rc == 0, err
    assert out.strip() == ""


def test_subagent_session_is_silent_without_calling_gh(
    mock_gh: dict, tmp_path: Path
) -> None:
    mock_gh["set_issue"](
        _issue_payload(next_due=_iso(_now() - datetime.timedelta(days=3)))
    )
    rc, out, err = run_hook(
        {"transcript_path": "/x/subagents/z.jsonl"}, mock_gh, tmp_path
    )
    assert rc == 0, err
    assert out.strip() == ""
    assert mock_gh["call_count"]() == 0
    assert not mock_gh["cache_file"].exists()


def test_six_hour_cache_avoids_second_gh_call_until_expired(
    mock_gh: dict, tmp_path: Path
) -> None:
    mock_gh["set_issue"](
        _issue_payload(next_due=_iso(_now() - datetime.timedelta(days=2, hours=2)))
    )

    rc1, out1, _ = run_hook(STDIN, mock_gh, tmp_path)
    assert rc1 == 0
    assert "2 days overdue" in out1
    assert mock_gh["call_count"]() == 1
    assert mock_gh["cache_file"].is_file()

    # Second run within 6h uses cache even if gh payload changes or disappears.
    mock_gh["payload_file"].unlink()
    rc2, out2, _ = run_hook(STDIN, mock_gh, tmp_path)
    assert rc2 == 0
    assert "2 days overdue" in out2
    assert mock_gh["call_count"]() == 1

    # Expire cache (>6h old) and provide a fresh dormant response -> re-fetches gh.
    cached = json.loads(mock_gh["cache_file"].read_text(encoding="utf-8"))
    cached["fetched_at"] = time.time() - (6 * 3600 + 10)
    mock_gh["cache_file"].write_text(json.dumps(cached), encoding="utf-8")
    mock_gh["set_issue"](
        _issue_payload(next_due=_iso(_now() + datetime.timedelta(days=5)))
    )

    rc3, out3, _ = run_hook(STDIN, mock_gh, tmp_path)
    assert rc3 == 0
    assert out3.strip() == ""
    assert mock_gh["call_count"]() == 2


def test_env_overrides_for_cache_file_repo_and_issue(
    mock_gh: dict, tmp_path: Path
) -> None:
    custom_cache = tmp_path / "custom-cache.json"
    mock_gh["set_issue"](
        _issue_payload(next_due=_iso(_now() - datetime.timedelta(days=4, hours=2)))
    )
    rc, out, err = run_hook(
        STDIN,
        mock_gh,
        tmp_path,
        extra_env={
            "PINPOINT_CHORES_CACHE_FILE": str(custom_cache),
            "PINPOINT_CHORES_REPO": "example/repo",
            "PINPOINT_CHORES_ISSUE": "99",
        },
    )
    assert rc == 0, err
    assert "4 days overdue" in out
    assert custom_cache.is_file()
    assert mock_gh["calls"]() == ["issue view 99 --repo example/repo --json body,state"]

    # Changing repo/issue against the same cache file must miss cache and re-fetch.
    mock_gh["set_issue"](
        _issue_payload(next_due=_iso(_now() + datetime.timedelta(days=2)))
    )
    rc2, out2, err2 = run_hook(
        STDIN,
        mock_gh,
        tmp_path,
        extra_env={
            "PINPOINT_CHORES_CACHE_FILE": str(custom_cache),
            "PINPOINT_CHORES_REPO": "example/other",
            "PINPOINT_CHORES_ISSUE": "100",
        },
    )
    assert rc2 == 0, err2
    assert out2.strip() == ""
    assert mock_gh["calls"]()[-1] == (
        "issue view 100 --repo example/other --json body,state"
    )


def test_gh_failure_fails_open_without_poisoning_cache(
    mock_gh: dict, tmp_path: Path
) -> None:
    mock_gh["payload_file"].unlink(missing_ok=True)
    rc, out, _ = run_hook(STDIN, mock_gh, tmp_path)
    assert rc == 0
    assert out.strip() == ""
    assert not mock_gh["cache_file"].exists()


def test_missing_gh_on_path_fails_open(mock_gh: dict, tmp_path: Path) -> None:
    # Isolate a bin dir containing only python3/bash tools so no real gh is reachable.
    isolated_bin = tmp_path / "no_gh_bin"
    isolated_bin.mkdir()
    for tool in ("bash", "cat", "printf", "python3"):
        real = subprocess.run(
            ["bash", "-c", f"command -v {tool}"],
            capture_output=True,
            text=True,
            check=True,
        ).stdout.strip()
        (isolated_bin / tool).symlink_to(real)

    rc, out, _ = run_hook(
        STDIN,
        mock_gh,
        tmp_path,
        extra_env={"PATH": str(isolated_bin)},
    )
    assert rc == 0
    assert out.strip() == ""


def test_malformed_json_from_gh_or_cache_fails_open(
    mock_gh: dict, tmp_path: Path
) -> None:
    mock_gh["cache_file"].parent.mkdir(parents=True, exist_ok=True)
    mock_gh["cache_file"].write_text("{corrupt cache", encoding="utf-8")
    mock_gh["payload_file"].write_text("not valid json", encoding="utf-8")

    rc, out, _ = run_hook(STDIN, mock_gh, tmp_path)
    assert rc == 0
    assert out.strip() == ""
