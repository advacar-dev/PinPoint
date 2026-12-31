#!/usr/bin/env bash
# check-pytest.sh — Run pytest with the pinned packages in scripts/requirements.txt.

set -euo pipefail

if ! command -v python3 >/dev/null 2>&1; then
  cat >&2 <<'EOF'
Error: python3 not found on PATH.

Install the locked PinPoint toolchain first:

  mise install --locked

EOF
  exit 1
fi

exec python3 "$(dirname "${BASH_SOURCE[0]}")/python_tools.py" -m pytest "$@"
