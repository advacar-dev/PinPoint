#!/usr/bin/env bash
# remote-env-setup.sh — idempotent bootstrap for remote cloud agent environments
# (invoked by .agents/environment.json on fresh container boot).
#
# Installs the locked PinPoint toolchain (mise, Node, Python, pnpm, Supabase CLI,
# linters), Python workflow deps, pnpm packages, system tools (psql, GNU parallel,
# libatomic1), and a default .env.local for plain clones.
#
# Playwright browser binaries are intentionally omitted to keep cold boot fast;
# run `pnpm exec playwright install chromium` on demand when a task runs E2E.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:$PATH"

# Non-interactive subshells (e.g. tool commands via BASH_ENV=~/.bashrc) exit early
# under Ubuntu's default ~/.bashrc guard, hiding mise shims from PATH.
if [ "$(uname -s)" = "Linux" ] && [ -f "$HOME/.bashrc" ]; then
  sed -i '/case \$- in/,/esac/d' "$HOME/.bashrc"
  # shellcheck disable=SC2016 # write literal $HOME/$PATH into ~/.bashrc
  path_line='export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:$PATH"'
  grep -qxF "$path_line" "$HOME/.bashrc" || printf '\n%s\n' "$path_line" >>"$HOME/.bashrc"
fi

# System packages required by PinPoint on Debian/Ubuntu (psql for db:reset/seeds,
# GNU parallel for scripts/tests/test_heavy_run.py, libatomic1 for Node on Linux).
if command -v apt-get >/dev/null 2>&1; then
  apt_pkgs=()
  command -v psql >/dev/null 2>&1 || apt_pkgs+=(postgresql-client)
  if ! command -v sem >/dev/null 2>&1 || ! grep -q '^GNU parallel' < <(sem --version 2>/dev/null); then
    apt_pkgs+=(parallel)
  fi
  if command -v dpkg >/dev/null 2>&1 && ! dpkg -s libatomic1 >/dev/null 2>&1; then
    apt_pkgs+=(libatomic1)
  fi
  if [ "${#apt_pkgs[@]}" -gt 0 ]; then
    if [ "$(id -u)" -eq 0 ]; then
      DEBIAN_FRONTEND=noninteractive apt-get update -qq
      DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${apt_pkgs[@]}"
    elif command -v sudo >/dev/null 2>&1; then
      sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
      sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${apt_pkgs[@]}"
    else
      echo "remote-env-setup: missing system packages (${apt_pkgs[*]}) and no root/sudo available" >&2
      exit 1
    fi
  fi
fi

# Install mise if absent, then install PinPoint's locked toolchain (ignoring
# global ~/.config/mise so unlocked global tools like ratchet do not break
# `--locked` on repeat runs).
if ! command -v mise >/dev/null 2>&1; then
  curl -fsSL https://mise.run | sh
fi
mise trust "$REPO_ROOT/mise.toml"
MISE_IGNORED_CONFIG_PATHS="${XDG_CONFIG_HOME:-$HOME/.config}/mise" mise install --locked

# Tools required by `pnpm run check:linters` / agent workflows outside mise.toml.
# Run from $HOME so `mise use -g` does not touch the repo's mise.lock.
if ! command -v ratchet >/dev/null 2>&1; then
  mise -C "$HOME" use -g aqua:sethvargo/ratchet
fi
if ! command -v rg >/dev/null 2>&1; then
  mise -C "$HOME" use -g ripgrep
fi

# Python workflow dependencies (pytest, pytest-xdist, pyyaml, yamllint).
# `mise reshim` exposes pip-installed console scripts (yamllint, pytest) on PATH.
mise exec -- python3 -m pip install --quiet -r "$REPO_ROOT/scripts/requirements.txt"
mise reshim

# Node dependencies.
mise exec -- pnpm install --frozen-lockfile

# Plain-clone default .env.local (never clobber an existing worktree/custom file).
if [ ! -f "$REPO_ROOT/.env.local" ] && [ -f "$REPO_ROOT/.env.example" ]; then
  cp "$REPO_ROOT/.env.example" "$REPO_ROOT/.env.local"
fi
