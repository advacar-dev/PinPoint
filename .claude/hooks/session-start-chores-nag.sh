#!/usr/bin/env bash
# session-start-chores-nag.sh — SessionStart hook: nudge when the weekly chores
# are overdue.
#
# Standing GitHub Issue advacar-dev/pinpoint-ops#7 ("Weekly Chores", private
# ops repo) holds the durable due-date + active state in a machine-readable HTML
# comment block:
#
#   <!-- chores-state:start -->
#   next_due: YYYY-MM-DD
#   state: dormant
#   <!-- chores-state:end -->
#
# This hook reads advacar-dev/pinpoint-ops#7 via `gh issue view` (backed by a
# 6-hour local TTL cache at ${XDG_CACHE_HOME:-$HOME/.cache}/pinpoint/chores-nag.json
# so repeated session starts do not burn GitHub API quota) and injects ONE line
# on stdout when `next_due` has passed:
#
#     🧹 Weekly chores are N days overdue — say "let's do chores".
#
# State machine (`next_due` vs UTC now, gated by GitHub issue state + `state:`):
#   - DORMANT  — `next_due` in the FUTURE             → no nag (between cycles).
#   - DUE      — `next_due` in the PAST, GitHub issue
#                is OPEN, and `state` is NOT
#                `in_progress` and NOT `closed`       → NAG.
#   - WORKING  — `state: in_progress`                 → no nag (chores under way).
#   - CLOSED   — GitHub issue is CLOSED               → no nag.
#   - UNARMED  — missing block or missing `next_due`  → no nag.
#
# Runbook: .agents/skills/pinpoint-chores/SKILL.md.
#
# Guardrails:
#   - Best-effort fail-open: every failure path (missing `gh`, offline/auth
#     error, 4s timeout, malformed JSON) exits 0 silently without blocking
#     session start or poisoning the cache.
#   - Skips subagent sessions (`transcript_path` matching `*/subagents/*`).
#   - Environment overrides for hermetic unit tests:
#       PINPOINT_CHORES_CACHE_FILE, PINPOINT_CHORES_CACHE_TTL_SECONDS,
#       PINPOINT_CHORES_REPO, PINPOINT_CHORES_ISSUE.

set -u

command -v gh >/dev/null 2>&1 || exit 0
command -v python3 >/dev/null 2>&1 || exit 0

# Read stdin JSON (best-effort). Skip subagent sessions before touching cache or network.
INPUT=""
if [[ ! -t 0 ]]; then
  INPUT=$(cat)
fi
if [[ -n "$INPUT" ]]; then
  TRANSCRIPT_PATH=$(
    printf '%s' "$INPUT" | python3 -c '
import json, sys
try:
    print(json.load(sys.stdin).get("transcript_path") or "")
except Exception:
    print("")
' 2>/dev/null
  ) || TRANSCRIPT_PATH=""
  case "$TRANSCRIPT_PATH" in
    */subagents/*) exit 0 ;;
    *) ;;
  esac
fi

CACHE_FILE="${PINPOINT_CHORES_CACHE_FILE:-${XDG_CACHE_HOME:-$HOME/.cache}/pinpoint/chores-nag.json}"
CHORES_REPO="${PINPOINT_CHORES_REPO:-advacar-dev/pinpoint-ops}"
CHORES_ISSUE="${PINPOINT_CHORES_ISSUE:-7}"
CACHE_TTL="${PINPOINT_CHORES_CACHE_TTL_SECONDS:-21600}"

# Check for a fresh cached issue payload matching repo + issue (6-hour default TTL).
CACHED_JSON=$(
  python3 -c '
import json, pathlib, sys, time

cache_path = pathlib.Path(sys.argv[1])
ttl = int(sys.argv[2])
expected_repo = sys.argv[3]
expected_issue = str(sys.argv[4])
if not cache_path.is_file():
    sys.exit(1)
data = json.loads(cache_path.read_text(encoding="utf-8"))
if not isinstance(data, dict):
    sys.exit(1)
if data.get("repo") != expected_repo or str(data.get("issue_number")) != expected_issue:
    sys.exit(1)
fetched_at = data.get("fetched_at")
issue = data.get("issue")
if not isinstance(fetched_at, (int, float)) or not isinstance(issue, dict):
    sys.exit(1)
age = time.time() - float(fetched_at)
if age < -60 or age >= ttl:
    sys.exit(1)
print(json.dumps(issue))
' "$CACHE_FILE" "$CACHE_TTL" "$CHORES_REPO" "$CHORES_ISSUE" 2>/dev/null
) || CACHED_JSON=""

if [[ -n "$CACHED_JSON" ]]; then
  JSON="$CACHED_JSON"
else
  # Time-bounded `gh issue view` using the timeout/gtimeout/perl-alarm ladder so
  # offline or hung network calls never stall session start.
  if command -v timeout >/dev/null 2>&1; then
    JSON=$(timeout 4 gh issue view "$CHORES_ISSUE" --repo "$CHORES_REPO" --json body,state 2>/dev/null) || exit 0
  elif command -v gtimeout >/dev/null 2>&1; then
    JSON=$(gtimeout 4 gh issue view "$CHORES_ISSUE" --repo "$CHORES_REPO" --json body,state 2>/dev/null) || exit 0
  else
    JSON=$(perl -e '
      use strict;
      $SIG{ALRM} = sub { kill 15, -$$; exit 0 };
      alarm 4;
      setpgrp 0, 0;
      exec @ARGV
    ' gh issue view "$CHORES_ISSUE" --repo "$CHORES_REPO" --json body,state 2>/dev/null) || exit 0
  fi
  [[ -n "$JSON" ]] || exit 0

  # Atomically write valid JSON payloads to the local cache (best-effort).
  printf '%s' "$JSON" | python3 -c '
import json, os, pathlib, sys, tempfile, time

cache_path = pathlib.Path(sys.argv[1])
repo = sys.argv[2]
issue_num = str(sys.argv[3])
issue = json.loads(sys.stdin.read())
if not isinstance(issue, dict) or "state" not in issue or "body" not in issue:
    sys.exit(0)
cache_path.parent.mkdir(parents=True, exist_ok=True)
payload = (
    json.dumps(
        {
            "fetched_at": time.time(),
            "repo": repo,
            "issue_number": issue_num,
            "issue": issue,
        }
    )
    + "\n"
)
fd, tmp_name = tempfile.mkstemp(
    prefix=".chores-nag.", suffix=".tmp", dir=str(cache_path.parent)
)
try:
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(payload)
    os.replace(tmp_name, cache_path)
except Exception:
    try:
        os.unlink(tmp_name)
    except OSError:
        pass
' "$CACHE_FILE" "$CHORES_REPO" "$CHORES_ISSUE" 2>/dev/null || true
fi

MSG=$(
  printf '%s' "$JSON" | python3 -c '
import datetime, json, re, sys

try:
    issue = json.load(sys.stdin)
except Exception:
    sys.exit(0)

if not isinstance(issue, dict):
    sys.exit(0)

if str(issue.get("state") or "").strip().upper() != "OPEN":
    sys.exit(0)

body = str(issue.get("body") or "")
match = re.search(
    r"<!--\s*chores-state:start\s*-->(.*?)<!--\s*chores-state:end\s*-->",
    body,
    re.DOTALL,
)
if not match:
    sys.exit(0)

fields = {}
for raw_line in match.group(1).splitlines():
    line = raw_line.strip()
    if not line or ":" not in line:
        continue
    key, val = line.split(":", 1)
    fields[key.strip().lower()] = val.strip()

chores_state = fields.get("state", "").lower()
if chores_state in ("in_progress", "closed"):
    sys.exit(0)

next_due = fields.get("next_due", "")
if not next_due:
    sys.exit(0)

try:
    dt = datetime.datetime.fromisoformat(next_due.replace("Z", "+00:00"))
except Exception:
    sys.exit(0)

if dt.tzinfo is None:
    dt = dt.replace(tzinfo=datetime.timezone.utc)

now = datetime.datetime.now(datetime.timezone.utc)
if now <= dt:
    sys.exit(0)

days = (now - dt).days
if days < 1:
    print("🧹 Weekly chores are due today — say \"let\x27s do chores\".")
else:
    unit = "day" if days == 1 else "days"
    print(f"🧹 Weekly chores are {days} {unit} overdue — say \"let\x27s do chores\".")
' 2>/dev/null
) || exit 0

[[ -n "$MSG" ]] && printf '%s\n' "$MSG"
exit 0
