#!/usr/bin/env python3
"""The one `gh` CLI wrapper shared by the Python workflow scripts.

`pr-watch.py` and any other Python workflow script that needs "run gh, return
stdout, raise on a non-zero exit" call `run_gh(...)`, passing their own
exception type to keep their error contract at the call boundary.

Import it from a sibling script with the directory on `sys.path` (a script run as
`python3 scripts/workflow/<name>.py` has it there already; a test loading the
script by path does not, so the importer inserts its own directory first).
"""

from __future__ import annotations

import os
import subprocess

# Where PinPoint's pull requests live, whatever remotes this clone has. Left to
# itself, `gh` picks a repository from the remotes, which in a contributor's
# clone is their fork.
REPOSITORY = "advacar-dev/PinPoint"


def run_gh(
    *args: str, error: type[Exception] = RuntimeError, repo: str | None = None
) -> str:
    """Run a gh CLI command, returning stripped stdout; raise `error` on failure.

    `repo` (owner/name) is the repository the command acts on, over the clone's
    remotes and any GH_REPO already set.
    """
    env = {**os.environ, "GH_REPO": repo} if repo else None
    result = subprocess.run(["gh", *args], capture_output=True, text=True, env=env)
    if result.returncode != 0:
        raise error(result.stderr.strip() or f"gh {args[0]} failed")
    return result.stdout.strip()
