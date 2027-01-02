#!/usr/bin/env python3
"""
This checkout's Supabase stack: `pnpm supabase:start|stop|restart|status|destroy`.

Each checkout has its own stack, run by the Supabase CLI's stack mode
(`[experimental.stack]` in supabase/config.toml). The CLI picks free ports, so
`start` writes the addresses it reports into .env.local.

The CLI names a stack after the checkout *and its branch*, so switching branches
would normally select a new, empty one. This script looks the stack up by
folder and passes its ID instead, which keeps one stack and its data until the
worktree is removed or `destroy` is run.

CI and other fixed-port runners do not use this script: they run the classic mode on fixed ports,
with SUPABASE_EXPERIMENTAL_STACK_ENABLED=false.

Also holds the helpers worktree_cleanup.py and worktree_reap.py share.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import urllib.request
from dataclasses import dataclass
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from worktree_setup import (  # noqa: E402
    dev_port,
    get_main_worktree,
    parse_env_text,
)

#: Marks a stack as PinPoint's in `supabase stack list`, which covers every
#: project on the machine. The orphan cleanup relies on it.
STACK_NAME = "pinpoint"
STACK_MODE_ENV_KEY = "SUPABASE_EXPERIMENTAL_STACK_ENABLED"
REPO_ROOT = Path(__file__).resolve().parent.parent

#: The first start downloads the service images.
START_TIMEOUT_SECONDS = 900
COMMAND_TIMEOUT_SECONDS = 120

#: Keys older versions wrote to .env.local that nothing reads any more.
RETIRED_ENV_KEYS = ("PINPOINT_SUPABASE_BACKEND",)

STACK_ENV_HEADER = "# Written by `pnpm supabase:start`"
KEPT_ENV_HEADER = "# Kept from the previous .env.local"
GENERATED_ENV_MARKER = "PORTS MANAGED BY worktree_setup.py"
INHERITED_ENV_HEADER = "# From the main checkout's .env.local"


class StackError(RuntimeError):
    """The Supabase CLI could not answer or act. Callers must treat the state
    of the stacks as unknown, never as "there are none"."""


@dataclass(frozen=True)
class Stack:
    id: str
    name: str
    root: str


def run_supabase(
    *args: str,
    cwd: Path = REPO_ROOT,
    env: dict[str, str] | None = None,
    timeout: float | None = COMMAND_TIMEOUT_SECONDS,
) -> dict[str, object]:
    """Run a stack-mode CLI command and return its JSON, or raise StackError."""
    command = ["supabase", *args, "--output-format", "json"]
    label = f"`supabase {' '.join(args)}`"
    child_env = {
        **os.environ,
        **(env or {}),
        STACK_MODE_ENV_KEY: "true",
        "SUPABASE_TELEMETRY_DISABLED": "1",
    }
    try:
        result = subprocess.run(
            command,
            cwd=cwd,
            env=child_env,
            capture_output=True,
            text=True,
            timeout=timeout,
            stdin=subprocess.DEVNULL,
        )
    except FileNotFoundError as exc:
        raise StackError("the Supabase CLI is not installed") from exc
    except subprocess.TimeoutExpired as exc:
        raise StackError(f"{label} timed out after {exc.timeout:.0f}s") from exc
    except OSError as exc:
        raise StackError(f"could not run {label}: {exc}") from exc

    try:
        output = json.loads(result.stdout)
    except ValueError:
        output = None
    if result.returncode != 0 or not isinstance(output, dict):
        error = output.get("error") if isinstance(output, dict) else None
        detail = (
            error.get("message")
            if isinstance(error, dict)
            else result.stderr.strip()[-2000:] or f"exit status {result.returncode}"
        )
        raise StackError(f"{label} failed: {detail}")
    return output


def list_stacks(timeout: float | None = COMMAND_TIMEOUT_SECONDS) -> list[Stack]:
    """Every stack on this machine, running or stopped, for any project."""
    output = run_supabase("stack", "list", timeout=timeout)
    try:
        return [
            Stack(id=s["id"], name=s["name"], root=s["project_root"])
            for s in output["stacks"]  # type: ignore[attr-defined]
        ]
    except (KeyError, TypeError) as exc:
        raise StackError(
            f"`supabase stack list` returned an unexpected shape: {exc!r}"
        ) from exc


def stacks_in(root: Path, stacks: list[Stack]) -> list[Stack]:
    """The stacks that belong to one checkout."""
    target = os.path.realpath(root)
    return [s for s in stacks if os.path.realpath(s.root) == target]


def may_have_stack(root: Path) -> bool:
    """Whether a stack was ever started here, judged by the files a start leaves
    behind. For callers that could not ask the CLI."""
    traces = (".env.local", "supabase/supabase.lock")
    return any((root / trace).exists() for trace in traces)


def destroy_stack(stack: Stack) -> None:
    """Delete a stack and its data, or raise StackError."""
    run_supabase("stack", "destroy", "--stack", stack.id, "--yes")


def find_stack(root: Path) -> Stack | None:
    """This checkout's stack, whichever branch it was created on."""
    found = [s for s in stacks_in(root, list_stacks()) if s.name == STACK_NAME]
    if len(found) > 1:
        ids = ", ".join(s.id[:12] for s in found)
        raise StackError(
            f"this checkout has {len(found)} stacks named {STACK_NAME} ({ids}); "
            "remove the extra one with `supabase stack destroy --stack <id>`"
        )
    return found[0] if found else None


# =============================================================================
# .env.local
# =============================================================================


def set_env_values(text: str, values: dict[str, str], header: str) -> str:
    """Set keys in dotenv text. Existing lines are replaced where they stand,
    missing keys are added at the end under `header`, and everything else is
    left alone."""
    lines = text.splitlines()
    missing = dict(values)
    for index, line in enumerate(lines):
        match = re.match(r"\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=", line)
        if match and match.group(1) in values:
            key = match.group(1)
            lines[index] = f"{key}={values[key]}"
            missing.pop(key, None)
    if missing:
        lines += ["", header]
        lines += [f"{key}={value}" for key, value in missing.items()]
    return "\n".join(lines).strip("\n") + "\n"


def drop_env_keys(text: str, keys: tuple[str, ...]) -> str:
    pattern = re.compile(rf"\s*(?:export\s+)?(?:{'|'.join(keys)})\s*=")
    return "\n".join(line for line in text.splitlines() if not pattern.match(line))


def base_env_text(root: Path) -> str:
    """This checkout's .env.local, or the starting point for a new one:
    .env.example plus the main checkout's own values (Discord tokens and such)."""
    env_file = root / ".env.local"
    example = (root / ".env.example").read_text()
    if env_file.exists():
        text = env_file.read_text()
        if GENERATED_ENV_MARKER not in text:
            return text
        # An older version generated this file; its comments no longer apply.
        return set_env_values(example, parse_env_text(text), KEPT_ENV_HEADER)
    text = example
    main_env = get_main_worktree(root) / ".env.local"
    if main_env.exists():
        inherited = parse_env_text(main_env.read_text())
        text = set_env_values(text, inherited, INHERITED_ENV_HEADER)
    return text


def stack_env_values(started: dict[str, object], port: int) -> dict[str, str]:
    """The .env.local values for a started stack, from `supabase start`'s JSON."""
    try:
        env = started["env"]
        endpoints = started["endpoints"]
        ports = {
            name: str(endpoints[name]["port"])  # type: ignore[index]
            for name in ("pooler.sql", "mail.http", "mail.smtp")
        }
        api_url = env["API_URL"].replace("127.0.0.1", "localhost")  # type: ignore[index]
        db_url = env["DB_URL"].replace("127.0.0.1", "localhost")  # type: ignore[index]
        publishable_key = env["PUBLISHABLE_KEY"]  # type: ignore[index]
        service_role_key = env["SERVICE_ROLE_KEY"]  # type: ignore[index]
    except (KeyError, TypeError, AttributeError) as exc:
        raise StackError(
            f"`supabase start` did not report an expected address: {exc!r}"
        ) from exc
    return {
        "PORT": str(port),
        "NEXT_PUBLIC_SITE_URL": f"http://localhost:{port}",
        "NEXT_PUBLIC_SUPABASE_URL": api_url,
        "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY": publishable_key,
        "SUPABASE_SERVICE_ROLE_KEY": service_role_key,
        "POSTGRES_URL": db_url,
        "POSTGRES_URL_NON_POOLING": db_url,
        "POSTGRES_POOLER_URL": "postgresql://postgres.pooler-dev:postgres"
        f"@localhost:{ports['pooler.sql']}/postgres",
        "MAILPIT_HOST": "localhost",
        "MAILPIT_PORT": ports["mail.http"],
        "MAILPIT_SMTP_PORT": ports["mail.smtp"],
        "INBUCKET_PORT": ports["mail.http"],
        "INBUCKET_SMTP_PORT": ports["mail.smtp"],
    }


def write_env_file(path: Path, text: str) -> None:
    """Replace the file in one step, readable only by its owner."""
    temp = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    descriptor = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w") as handle:
        handle.write(text)
    temp.replace(path)


# =============================================================================
# Commands
# =============================================================================


def start(root: Path) -> None:
    stack = find_stack(root)
    port = dev_port(root)
    env_text = drop_env_keys(base_env_text(root), RETIRED_ENV_KEYS)
    env_file = root / ".env.local"
    # supabase/config.toml reads the Google and Discord apps' credentials
    # from the environment; sign-in links and passkeys use this checkout's dev server.
    own_values = parse_env_text(env_text)
    child_env = {
        key: own_values[key].strip("\"'")
        for key in (
            "DISCORD_CLIENT_ID",
            "DISCORD_CLIENT_SECRET",
            "GOOGLE_CLIENT_ID",
            "GOOGLE_CLIENT_SECRET",
        )
        if own_values.get(key) and not os.environ.get(key)
    }
    child_env["SUPABASE_AUTH_SITE_URL"] = f"http://localhost:{port}"
    child_env["SUPABASE_AUTH_WEBAUTHN_RP_ORIGINS"] = f"http://localhost:{port}"

    print("Starting Supabase...", file=sys.stderr)
    started = run_supabase(
        "start",
        "--stack",
        stack.id if stack else STACK_NAME,
        "--runtime",
        "docker",
        cwd=root,
        env=child_env,
        timeout=START_TIMEOUT_SECONDS,
    )
    values = stack_env_values(started, port)
    write_env_file(env_file, set_env_values(env_text, values, STACK_ENV_HEADER))
    print(f"Supabase is running at {values['NEXT_PUBLIC_SUPABASE_URL']}.")
    print(f"Test inbox: http://localhost:{values['MAILPIT_PORT']}")
    if stack is None:
        print("This is a new, empty stack. Next: pnpm run db:reset")


def stop(root: Path) -> None:
    stack = find_stack(root)
    if stack is None:
        print("This checkout has no Supabase stack.")
        return
    run_supabase("stop", "--stack", stack.id, cwd=root)
    print("Supabase stopped. Its data is kept.")


def destroy(root: Path) -> None:
    """Delete this checkout's stack and data. The next start creates a new one."""
    stack = find_stack(root)
    if stack is None:
        print("This checkout has no Supabase stack.")
        return
    destroy_stack(stack)
    print("Supabase stack and its data deleted.")


def restart(root: Path) -> None:
    if find_stack(root) is not None:
        stop(root)
    start(root)


def status(root: Path) -> None:
    stack = find_stack(root)
    if stack is None:
        print("stack:   none (create it with: pnpm supabase:start)")
        return
    print(f"stack:   {stack.id[:12]}")
    try:
        urls = run_supabase("status", "--stack", stack.id, "--env", cwd=root)
    except StackError as exc:
        print(f"health:  not running ({exc})")
        return
    for label, key in (("api", "API_URL"), ("db", "DB_URL"), ("inbox", "MAILPIT_URL")):
        print(f"{label + ':':<8} {urls.get(key, 'unknown')}")
    try:
        with urllib.request.urlopen(f"{urls['API_URL']}/auth/v1/health", timeout=10):
            print("health:  ok")
    except (OSError, KeyError, ValueError):
        print("health:  sign-in service is not responding")


COMMANDS = {
    "start": start,
    "stop": stop,
    "restart": restart,
    "status": status,
    "destroy": destroy,
}


def main() -> int:
    if len(sys.argv) != 2 or sys.argv[1] not in COMMANDS:
        print(
            f"Usage: python3 scripts/supabase_stack.py {'|'.join(COMMANDS)}",
            file=sys.stderr,
        )
        return 2
    if os.environ.get(STACK_MODE_ENV_KEY, "").strip().lower() in ("false", "0"):
        print(
            f"supabase-stack: {STACK_MODE_ENV_KEY} is off, so this environment "
            "(such as CI) manages its own fixed-port stack.",
            file=sys.stderr,
        )
        return 1
    try:
        COMMANDS[sys.argv[1]](REPO_ROOT)
    except (StackError, OSError, RuntimeError, subprocess.CalledProcessError) as exc:
        print(f"supabase-stack: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
