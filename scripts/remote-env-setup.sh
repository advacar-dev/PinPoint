#!/usr/bin/env bash
# remote-env-setup.sh — idempotent bootstrap for remote cloud agent environments.
#
# Entry points:
#   - Antigravity Remote: invoked automatically by .agents/environment.json.
#   - Claude Code Cloud (claude.ai/customize/environments → Setup script):
#       bash "$(ls -d ~/PinPoint /home/*/PinPoint /root/PinPoint 2>/dev/null | head -1)/scripts/remote-env-setup.sh"
#
# Installs the locked PinPoint toolchain (mise, Node, Python, pnpm, Supabase CLI,
# linters), Python workflow deps, pnpm packages, system tools (psql, GNU parallel,
# libatomic1 — best-effort on restricted networks), and a default .env.local for
# plain clones. When run as root (e.g. Claude Code cloud provisioning), installs
# mise system-wide under /usr/local so both root and non-root agent shells can
# use the shims.
#
# Playwright browser binaries are intentionally omitted to keep cold boot fast;
# run `pnpm exec playwright install chromium` on demand when a task runs E2E.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

IS_ROOT=0
if [ "$(id -u)" -eq 0 ]; then
  IS_ROOT=1
fi

append_line_once() {
  local rc_file="$1"
  local line="$2"
  [ -f "$rc_file" ] || return 0
  grep -qxF "$line" "$rc_file" || printf '\n%s\n' "$line" >>"$rc_file"
}

wire_bashrc_line() {
  local rc_file="$1"
  local line="$2"
  [ -f "$rc_file" ] || return 0
  # Strip Ubuntu's default non-interactive early-return guard so non-interactive
  # subshells (e.g. BASH_ENV=~/.bashrc) pick up PATH and mise exports.
  if [ "$(uname -s)" = "Linux" ]; then
    sed -i '/case \$- in/,/esac/d' "$rc_file"
  fi
  append_line_once "$rc_file" "$line"
}

if [ "$IS_ROOT" -eq 1 ]; then
  # System-wide paths so non-root agent shells can traverse and execute tools
  # installed during root container provisioning (/root is typically 0700).
  export MISE_INSTALL_PATH="/usr/local/bin/mise"
  export MISE_DATA_DIR="/usr/local/share/mise"
  export MISE_CACHE_DIR="/usr/local/share/mise/cache"
  export MISE_STATE_DIR="/usr/local/share/mise/state"
  export MISE_CONFIG_DIR="/etc/mise"
  export MISE_TRUSTED_CONFIG_PATHS="$REPO_ROOT"
  export pnpm_config_store_dir="/usr/local/share/pnpm/store"
  export PATH="/usr/local/share/mise/shims:/usr/local/bin:$PATH"
  mkdir -p "$MISE_DATA_DIR" "$MISE_CACHE_DIR" "$MISE_STATE_DIR" "$MISE_CONFIG_DIR" "$pnpm_config_store_dir"
  MISE_GLOBAL_DIR="$MISE_CONFIG_DIR"
else
  export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:$PATH"
  MISE_GLOBAL_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/mise"
  if [ "$(uname -s)" = "Linux" ]; then
    # shellcheck disable=SC2016 # write literal $HOME/$PATH into ~/.bashrc
    wire_bashrc_line "$HOME/.bashrc" 'export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:$PATH"'
  fi
fi

# System packages required by PinPoint on Debian/Ubuntu (psql for db:reset/seeds,
# GNU parallel for scripts/tests/test_heavy_run.py, libatomic1 for Node on Linux).
# Best-effort so restricted-egress environments (e.g. Claude Code Limited network)
# still complete bootstrap for dev:lite, check, unit, and PGlite tests.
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
    apt_cmd=()
    if [ "$IS_ROOT" -eq 1 ]; then
      apt_cmd=(env DEBIAN_FRONTEND=noninteractive apt-get)
    elif command -v sudo >/dev/null 2>&1; then
      apt_cmd=(sudo DEBIAN_FRONTEND=noninteractive apt-get)
    fi
    if [ "${#apt_cmd[@]}" -gt 0 ]; then
      if ! ("${apt_cmd[@]}" update -qq && "${apt_cmd[@]}" install -y --no-install-recommends -qq "${apt_pkgs[@]}"); then
        echo "remote-env-setup: WARNING: could not install apt packages (${apt_pkgs[*]}) — continuing" >&2
      fi
    else
      echo "remote-env-setup: WARNING: missing apt packages (${apt_pkgs[*]}) and no root/sudo — continuing" >&2
    fi
  fi
fi

# Install mise if absent, then install PinPoint's locked toolchain (ignoring
# global mise config so unlocked global tools like ratchet do not break
# `--locked` on repeat runs).
if ! command -v mise >/dev/null 2>&1; then
  curl -fsSL https://mise.run | sh
fi
mise trust "$REPO_ROOT/mise.toml"
MISE_IGNORED_CONFIG_PATHS="$MISE_GLOBAL_DIR" mise install --locked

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

# Node dependencies. When running as root inside a non-root checkout (Claude Code
# cloud), allow husky's git calls via temporary safe.directory without editing
# global gitconfig, then restore ownership for the checkout owner.
repo_uid=""
repo_gid=""
if [ "$IS_ROOT" -eq 1 ] && [ "$(uname -s)" = "Linux" ]; then
  repo_uid="$(stat -c '%u' "$REPO_ROOT")"
  repo_gid="$(stat -c '%g' "$REPO_ROOT")"
fi

if [ "$IS_ROOT" -eq 1 ] && [ -n "$repo_uid" ] && [ "$repo_uid" != "0" ]; then
  GIT_CONFIG_COUNT=1 \
    GIT_CONFIG_KEY_0=safe.directory \
    GIT_CONFIG_VALUE_0="$REPO_ROOT" \
    mise exec -- pnpm install --frozen-lockfile
else
  mise exec -- pnpm install --frozen-lockfile
fi

# Plain-clone default .env.local (never clobber an existing worktree/custom file).
created_env_local=0
if [ ! -f "$REPO_ROOT/.env.local" ] && [ -f "$REPO_ROOT/.env.example" ]; then
  cp "$REPO_ROOT/.env.example" "$REPO_ROOT/.env.local"
  created_env_local=1
fi

# When provisioned as root, publish the system-wide mise environment to all
# shells and ensure non-root checkout owners can read/write installed artifacts.
if [ "$IS_ROOT" -eq 1 ]; then
  chmod -R a+rX "$MISE_DATA_DIR" "$MISE_CONFIG_DIR" "$pnpm_config_store_dir"

  profile_script="/etc/profile.d/pinpoint-mise.sh"
  {
    printf '%s\n' 'export MISE_DATA_DIR="/usr/local/share/mise"'
    printf '%s\n' 'export MISE_STATE_DIR="/usr/local/share/mise/state"'
    printf '%s\n' 'export MISE_CONFIG_DIR="/etc/mise"'
    printf 'export MISE_TRUSTED_CONFIG_PATHS=%q\n' "$REPO_ROOT"
    # shellcheck disable=SC2016 # write literal $PATH into /etc/profile.d/pinpoint-mise.sh
    printf '%s\n' 'export PATH="/usr/local/share/mise/shims:/usr/local/bin:$PATH"'
  } >"$profile_script"
  chmod 644 "$profile_script"

  source_line='[ -r /etc/profile.d/pinpoint-mise.sh ] && . /etc/profile.d/pinpoint-mise.sh'
  append_line_once "/etc/bash.bashrc" "$source_line"
  wire_bashrc_line "/root/.bashrc" "$source_line"

  if [ -n "$repo_uid" ] && [ "$repo_uid" != "0" ]; then
    owner_home="$(awk -F: -v uid="$repo_uid" '$3 == uid {print $6; exit}' /etc/passwd || true)"
    if [ -n "$owner_home" ] && [ -f "$owner_home/.bashrc" ]; then
      wire_bashrc_line "$owner_home/.bashrc" "$source_line"
    fi
    if [ -d "$REPO_ROOT/node_modules" ]; then
      chown -R "${repo_uid}:${repo_gid}" "$REPO_ROOT/node_modules"
    fi
    if [ "$created_env_local" -eq 1 ]; then
      chown "${repo_uid}:${repo_gid}" "$REPO_ROOT/.env.local"
    fi
  fi
fi
