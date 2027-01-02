"""Tests for supabase_stack.py: finding a checkout's stack and writing .env.local.

The Supabase CLI is a stub on PATH that keeps its stacks in a JSON file.
"""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))

import supabase_stack as ss  # noqa: E402

SUPABASE_STUB = """#!PYTHON
import json, os, sys
args = sys.argv[1:]
state = json.load(open(STATE))
state["calls"].append(args)
state["site_url"] = os.environ.get("SUPABASE_AUTH_SITE_URL")
state["passkey_origins"] = os.environ.get("SUPABASE_AUTH_WEBAUTHN_RP_ORIGINS")
state["discord"] = os.environ.get("DISCORD_CLIENT_ID")
state["google"] = os.environ.get("GOOGLE_CLIENT_ID")
out = {}
if state["fail"]:
    out = {"error": {"message": state["fail"]}}
elif args[:2] == ["stack", "list"]:
    out = {"stacks": state["stacks"]}
elif args[:2] == ["stack", "destroy"]:
    state["stacks"] = [s for s in state["stacks"] if s["id"] != args[3]]
elif args[0] == "start":
    if not any(s["id"] == args[2] for s in state["stacks"]):
        root = os.getcwd()
        state["stacks"].append({"id": "new-id", "name": args[2], "project_root": root})
    port = 20000 + len(state["calls"])
    out = {
        "endpoints": {"pooler.sql": {"port": 3}, "mail.http": {"port": 4},
                      "mail.smtp": {"port": 5}},
        "env": {"API_URL": f"http://127.0.0.1:{port}",
                "DB_URL": "postgresql://postgres:postgres@127.0.0.1:2/postgres",
                "PUBLISHABLE_KEY": "pub", "SERVICE_ROLE_KEY": "service"},
    }
json.dump(state, open(STATE, "w"))
print("progress", file=sys.stderr)
print(json.dumps(out))
sys.exit(1 if state["fail"] else 0)
"""


class Cli:
    def __init__(self, path: Path) -> None:
        self.path = path
        path.write_text(json.dumps({"stacks": [], "calls": [], "fail": ""}))

    def read(self) -> dict[str, object]:
        return json.loads(self.path.read_text())

    def set(self, **changes: object) -> None:
        self.path.write_text(json.dumps({**self.read(), **changes}))


@pytest.fixture
def cli(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Cli:
    state = tmp_path / "state.json"
    stub = tmp_path / "bin" / "supabase"
    stub.parent.mkdir()
    stub.write_text(
        SUPABASE_STUB.replace("PYTHON", sys.executable).replace(
            "STATE", repr(str(state))
        )
    )
    stub.chmod(0o755)
    monkeypatch.setenv("PATH", f"{stub.parent}{os.pathsep}{os.environ['PATH']}")
    for name in (
        "DISCORD_CLIENT_ID",
        "DISCORD_CLIENT_SECRET",
        "GOOGLE_CLIENT_ID",
        "GOOGLE_CLIENT_SECRET",
        ss.STACK_MODE_ENV_KEY,
    ):
        monkeypatch.delenv(name, raising=False)
    return Cli(state)


@pytest.fixture
def root(tmp_path: Path) -> Path:
    """A main checkout with one linked worktree beside it."""
    root = tmp_path / "checkout"
    root.mkdir()
    (root / ".env.example").write_text(
        "# App\nPORT=3000\nEMAIL_TRANSPORT=smtp\n# DISCORD_CLIENT_ID=\n"
    )
    git(root, "init", "-q", "-b", "main")
    git(root, "add", ".")
    git(
        root,
        *("-c", "user.name=T", "-c", "user.email=t@example.invalid"),
        *("-c", "commit.gpgsign=false", "commit", "-q", "-m", "x"),
    )
    return root


def git(cwd: Path, *args: str) -> None:
    subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True)


def env_of(root: Path) -> dict[str, str]:
    return ss.parse_env_text((root / ".env.local").read_text())


def test_first_start_creates_the_stack_and_the_env_file(root: Path, cli: Cli) -> None:
    ss.start(root)

    assert [s["name"] for s in cli.read()["stacks"]] == ["pinpoint"]  # type: ignore[attr-defined]
    env = env_of(root)
    assert env["NEXT_PUBLIC_SUPABASE_URL"].startswith("http://localhost:2000")
    assert env["POSTGRES_URL"] == env["POSTGRES_URL_NON_POOLING"]
    assert "@localhost:2/" in env["POSTGRES_URL"]
    assert "postgres.pooler-dev" in env["POSTGRES_POOLER_URL"]
    assert "@localhost:3/" in env["POSTGRES_POOLER_URL"]
    assert (env["MAILPIT_PORT"], env["MAILPIT_SMTP_PORT"]) == ("4", "5")
    assert env["SUPABASE_SERVICE_ROLE_KEY"] == "service"
    assert env["EMAIL_TRANSPORT"] == "smtp"
    assert (root / ".env.local").stat().st_mode & 0o777 == 0o600


def test_a_branch_switch_reuses_the_stack(root: Path, cli: Cli) -> None:
    ss.start(root)
    git(root, "checkout", "-q", "-b", "another-branch")

    ss.start(root)

    state = cli.read()
    assert len(state["stacks"]) == 1  # type: ignore[arg-type]
    starts = [c for c in state["calls"] if c[0] == "start"]  # type: ignore[attr-defined]
    assert [c[2] for c in starts] == ["pinpoint", "new-id"]


def test_a_restart_updates_addresses_and_keeps_everything_else(
    root: Path, cli: Cli
) -> None:
    (root / ".env.local").write_text(
        "# mine\nMY_KEY='a b'\nNEXT_PUBLIC_SUPABASE_URL=http://old\n"
        "PINPOINT_SUPABASE_BACKEND=remote\nDEV_AUTOLOGIN_ENABLED=false\n"
    )
    (root / ".env.local").chmod(0o444)  # as older versions left it

    ss.start(root)

    text = (root / ".env.local").read_text()
    assert text.startswith("# mine\nMY_KEY='a b'\nNEXT_PUBLIC_SUPABASE_URL=http://loc")
    assert text.count("NEXT_PUBLIC_SUPABASE_URL=") == 1
    assert "DEV_AUTOLOGIN_ENABLED=false" in text
    assert "PINPOINT_SUPABASE_BACKEND" not in text


def test_a_file_generated_by_the_old_setup_is_rebuilt_with_its_values(
    root: Path, cli: Cli
) -> None:
    (root / ".env.local").write_text(
        f"# {ss.GENERATED_ENV_MARKER}\nPORT=3000\nDISCORD_CLIENT_ID=abc\n"
    )

    ss.start(root)

    assert ss.GENERATED_ENV_MARKER not in (root / ".env.local").read_text()
    assert env_of(root)["DISCORD_CLIENT_ID"] == "abc"
    assert cli.read()["discord"] == "abc"


def test_a_new_worktree_inherits_the_main_checkouts_own_values(
    root: Path, cli: Cli
) -> None:
    (root / ".env.local").write_text(
        "PORT=3000\nDISCORD_CLIENT_ID=abc\nGOOGLE_CLIENT_ID=def\n"
    )
    linked = root.parent / "linked"
    git(root, "worktree", "add", "-q", "-b", "x", str(linked))

    ss.start(linked)

    env = env_of(linked)
    assert (env["DISCORD_CLIENT_ID"], env["PORT"]) == ("abc", "3010")
    assert env["NEXT_PUBLIC_SITE_URL"] == "http://localhost:3010"
    assert cli.read()["site_url"] == "http://localhost:3010"
    assert cli.read()["passkey_origins"] == "http://localhost:3010"
    assert cli.read()["google"] == "def"


def test_other_checkouts_stacks_are_not_ours(root: Path, cli: Cli) -> None:
    other = {"id": "o", "name": "pinpoint", "project_root": str(root.parent / "other")}
    cli.set(stacks=[other])

    ss.stop(root)
    ss.destroy(root)

    assert ss.find_stack(root) is None
    assert cli.read()["stacks"] == [other]


def test_two_stacks_for_one_checkout_is_an_error(root: Path, cli: Cli) -> None:
    mine = {"name": "pinpoint", "project_root": str(root)}
    cli.set(stacks=[{"id": "a", **mine}, {"id": "b", **mine}])

    with pytest.raises(ss.StackError, match="2 stacks"):
        ss.start(root)


def test_a_cli_failure_carries_its_message_and_leaves_the_env_file(
    root: Path, cli: Cli
) -> None:
    cli.set(fail="Docker is not running")

    with pytest.raises(ss.StackError, match="Docker is not running"):
        ss.start(root)
    assert not (root / ".env.local").exists()


def test_a_missing_cli_is_an_error_not_an_empty_list(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PATH", str(tmp_path))

    with pytest.raises(ss.StackError, match="not installed"):
        ss.list_stacks()


@pytest.mark.parametrize("trace", [".env.local", "supabase/supabase.lock"])
def test_a_start_leaves_traces_of_the_stack(tmp_path: Path, trace: str) -> None:
    assert not ss.may_have_stack(tmp_path)

    (tmp_path / trace).parent.mkdir(exist_ok=True)
    (tmp_path / trace).touch()

    assert ss.may_have_stack(tmp_path)


def test_refuses_where_stack_mode_is_off(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv(ss.STACK_MODE_ENV_KEY, "false")
    monkeypatch.setattr(sys, "argv", ["supabase_stack.py", "start"])

    assert ss.main() == 1
    assert "fixed-port stack" in capsys.readouterr().err
