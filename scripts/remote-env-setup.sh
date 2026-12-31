#!/usr/bin/env bash
# remote-env-setup.sh — idempotent bootstrap for remote cloud agent environments.
#
# Entry points:
#   - Antigravity Remote: invoked automatically by .agents/environment.json.
#   - Claude Code Cloud (claude.ai/customize/environments → Setup script):
#       bash "$(ls -d ~/PinPoint /home/*/PinPoint /root/PinPoint 2>/dev/null | head -1)/scripts/remote-env-setup.sh"
#
# Installs the locked PinPoint toolchain (mise, Node, Python, pnpm, Supabase CLI,
# linters), Python workflow deps, pnpm packages, system tools (psql, libatomic1,
# iproute2 — best-effort on restricted networks), shared external skills
# (spec-driven-development), and a default .env.local for plain clones. When run
# as root (e.g. Claude Code cloud provisioning), installs mise system-wide under
# /usr/local so both root and non-root agent shells can use the shims.
#
# Playwright browser binaries are intentionally omitted to keep cold boot fast;
# run `pnpm exec playwright install chromium` on demand when a task runs E2E.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

# Pinned mise release (>= mise.toml min_version; bump here when raising
# min_version in mise.toml) with SHA-256 digests from
# https://github.com/jdx/mise/releases/download/v2026.12.21/SHASUMS256.txt
MISE_PIN_VERSION="v2026.12.21"
MISE_SHA256_LINUX_X64="2faaf2ca717f18a97600f3801a168ac8d8de44f0190e529937e0b917b874f132"
MISE_SHA256_LINUX_ARM64="ecc1d979f75d7d055c3416231582c9322f8327f3597f66a352ce5b240dcfc44d"

# Pinned timothyfroehlich/agent-skills commit and SHA-256 digest for
# skills/spec-driven-development/SKILL.md (bump together when updating the skill).
SPEC_SKILL_PIN_COMMIT="096d6c5c28a00fc5ede09e701a0d203298cd839a"
SPEC_SKILL_SHA256="2020aa567471ee95969daa058691fd64376eb57ad43485dac060b72a03617e06"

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

# Prepend ahead of Ubuntu's default `case $- in *i*) ;; *) return;; esac` guard
# so non-interactive BASH_ENV=~/.bashrc shells pick up PATH/mise without editing
# or removing the interactive guard below it. Uses a same-directory temp file
# with preserved mode/owner and atomic mv so an interrupted write never
# truncates the rc file.
prepend_line_once() {
  local rc_file="$1"
  local line="$2"
  [ -f "$rc_file" ] || return 0
  grep -qxF "$line" "$rc_file" && return 0
  local tmp
  tmp="$(mktemp "$(dirname "$rc_file")/.remote-env-setup.XXXXXX")"
  if {
    printf '%s\n' "$line"
    cat "$rc_file"
  } >"$tmp" && chmod --reference="$rc_file" "$tmp" && { [ "$IS_ROOT" -eq 0 ] || chown --reference="$rc_file" "$tmp"; }; then
    mv -f "$tmp" "$rc_file"
  else
    rm -f "$tmp"
    return 1
  fi
}

install_pinned_mise() {
  local dest="$1"
  local arch target expected_sha url work_dir archive actual_sha
  if [ "$(uname -s)" != "Linux" ]; then
    echo "remote-env-setup: automatic mise install is supported on Linux only; install mise manually" >&2
    exit 1
  fi
  arch="$(uname -m)"
  case "$arch" in
    x86_64 | amd64)
      target="linux-x64"
      expected_sha="$MISE_SHA256_LINUX_X64"
      ;;
    aarch64 | arm64)
      target="linux-arm64"
      expected_sha="$MISE_SHA256_LINUX_ARM64"
      ;;
    *)
      echo "remote-env-setup: unsupported Linux architecture '$arch' for pinned mise install" >&2
      exit 1
      ;;
  esac

  url="https://github.com/jdx/mise/releases/download/${MISE_PIN_VERSION}/mise-${MISE_PIN_VERSION}-${target}.tar.gz"
  work_dir="$(mktemp -d)"
  archive="$work_dir/mise.tar.gz"
  if ! curl -fsSL --connect-timeout 20 --max-time 180 -o "$archive" "$url"; then
    rm -rf "$work_dir"
    echo "remote-env-setup: failed to download mise ${MISE_PIN_VERSION} from $url" >&2
    exit 1
  fi
  actual_sha="$(sha256sum "$archive" | awk '{print $1}')"
  if [ "$actual_sha" != "$expected_sha" ]; then
    rm -rf "$work_dir"
    echo "remote-env-setup: SHA-256 mismatch for mise ${MISE_PIN_VERSION} (expected $expected_sha, got $actual_sha)" >&2
    exit 1
  fi
  tar -xzf "$archive" -C "$work_dir"
  mkdir -p "$(dirname "$dest")"
  install -m 755 "$work_dir/mise/bin/mise" "$dest"
  rm -rf "$work_dir"
}

# Install the shared `spec-driven-development` skill from timothyfroehlich/agent-skills
# (pinned to SPEC_SKILL_PIN_COMMIT + SPEC_SKILL_SHA256) into the target user's
# ~/.agents/skills/ (and symlink into ~/.claude/skills/ when distinct).
# Best-effort and idempotent so restricted-egress environments never abort.
install_spec_driven_skill() {
  local target_home="$1"
  local target_uid="${2:-}"
  local target_gid="${3:-}"
  local skills_dir="$target_home/.agents/skills"
  local skill_dir="$skills_dir/spec-driven-development"
  local skill_md="$skill_dir/SKILL.md"
  local claude_skills_dir="$target_home/.claude/skills"
  local claude_link="$claude_skills_dir/spec-driven-development"
  local installed=0
  local tmp_skill=""
  local actual_sha=""
  local p=""

  if [ -z "$target_home" ] || [ ! -d "$target_home" ]; then
    return 0
  fi
  if ! mkdir -p "$skills_dir" 2>/dev/null; then
    echo "remote-env-setup: WARNING: could not create $skills_dir — continuing" >&2
    return 0
  fi

  if [ -s "$skill_md" ]; then
    installed=1
  elif command -v gh >/dev/null 2>&1 \
    && gh auth status >/dev/null 2>&1 \
    && gh skill install timothyfroehlich/agent-skills skills/spec-driven-development --pin "$SPEC_SKILL_PIN_COMMIT" --dir "$skills_dir" --force >/dev/null 2>&1 \
    && [ -s "$skill_md" ]; then
    installed=1
  else
    if mkdir -p "$skill_dir" 2>/dev/null \
      && tmp_skill="$(mktemp "$skill_dir/.SKILL.md.XXXXXX" 2>/dev/null)" \
      && command -v curl >/dev/null 2>&1 \
      && curl -fsSL --connect-timeout 15 --max-time 60 \
        "https://raw.githubusercontent.com/timothyfroehlich/agent-skills/${SPEC_SKILL_PIN_COMMIT}/skills/spec-driven-development/SKILL.md" \
        -o "$tmp_skill" \
      && [ -s "$tmp_skill" ]; then
      if command -v sha256sum >/dev/null 2>&1; then
        actual_sha="$(sha256sum "$tmp_skill" | awk '{print $1}')"
      elif command -v shasum >/dev/null 2>&1; then
        actual_sha="$(shasum -a 256 "$tmp_skill" | awk '{print $1}')"
      fi
      if [ "$actual_sha" = "$SPEC_SKILL_SHA256" ]; then
        chmod 644 "$tmp_skill"
        mv -f "$tmp_skill" "$skill_md"
        installed=1
      else
        rm -f "$tmp_skill"
        rmdir "$skill_dir" 2>/dev/null || true
        echo "remote-env-setup: WARNING: SHA-256 mismatch for spec-driven-development SKILL.md (expected $SPEC_SKILL_SHA256, got ${actual_sha:-unavailable}) — continuing" >&2
      fi
    else
      [ -n "$tmp_skill" ] && rm -f "$tmp_skill"
      rmdir "$skill_dir" 2>/dev/null || true
      echo "remote-env-setup: WARNING: could not install spec-driven-development skill — continuing" >&2
    fi
  fi

  if [ "$installed" -eq 1 ] && mkdir -p "$claude_skills_dir" 2>/dev/null; then
    if [ ! "$claude_skills_dir" -ef "$skills_dir" ] && { [ ! -e "$claude_link" ] || [ -L "$claude_link" ]; }; then
      ln -sfn "../../.agents/skills/spec-driven-development" "$claude_link"
    fi
  fi

  if [ "$IS_ROOT" -eq 1 ] && [ -n "$target_uid" ] && [ "$target_uid" != "0" ]; then
    for p in "$target_home/.agents" "$skills_dir" "$target_home/.claude" "$claude_skills_dir"; do
      if [ -e "$p" ]; then
        chown "${target_uid}:${target_gid}" "$p"
      fi
    done
    if [ -d "$skill_dir" ]; then
      chown -R "${target_uid}:${target_gid}" "$skill_dir"
    fi
    if [ -L "$claude_link" ]; then
      chown -h "${target_uid}:${target_gid}" "$claude_link"
    fi
  fi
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
  MISE_INSTALL_PATH="$HOME/.local/bin/mise"
  export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:$PATH"
  MISE_GLOBAL_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/mise"
  if [ "$(uname -s)" = "Linux" ]; then
    # shellcheck disable=SC2016 # write literal $HOME/$PATH into ~/.bashrc
    prepend_line_once "$HOME/.bashrc" 'export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:$PATH"'
  fi
fi

# System packages required by PinPoint on Debian/Ubuntu (psql for db:reset/seeds,
# libatomic1 for Node on Linux, iproute2/ss for scripts/dev-stop.sh and
# scripts/tests/test_dev_stop.py). Best-effort so restricted-egress environments
# (e.g. Claude Code Limited network) still complete bootstrap for dev:lite,
# check, unit, and PGlite tests.
if command -v apt-get >/dev/null 2>&1; then
  apt_pkgs=()
  command -v psql >/dev/null 2>&1 || apt_pkgs+=(postgresql-client)
  if command -v dpkg >/dev/null 2>&1 && ! dpkg -s libatomic1 >/dev/null 2>&1; then
    apt_pkgs+=(libatomic1)
  fi
  # ss: dev-stop.sh needs it on Linux, where lsof can miss the Next.js listener.
  command -v ss >/dev/null 2>&1 || apt_pkgs+=(iproute2)
  if [ "${#apt_pkgs[@]}" -gt 0 ]; then
    apt_cmd=()
    if [ "$IS_ROOT" -eq 1 ]; then
      apt_cmd=(env DEBIAN_FRONTEND=noninteractive apt-get)
    elif command -v sudo >/dev/null 2>&1; then
      apt_cmd=(sudo -n env DEBIAN_FRONTEND=noninteractive apt-get)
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

# Install pinned, SHA-256-verified mise if absent, then install PinPoint's
# locked toolchain (ignoring global mise config so unlocked global tools like
# ratchet do not break `--locked` on repeat runs).
if ! command -v mise >/dev/null 2>&1; then
  install_pinned_mise "$MISE_INSTALL_PATH"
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
# global gitconfig, then restore ownership for the checkout owner (including
# .git/config and .husky/_ that husky's `prepare` writes).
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
    printf '%s\n' 'export pnpm_config_store_dir="/usr/local/share/pnpm/store"'
    printf 'export MISE_TRUSTED_CONFIG_PATHS=%q\n' "$REPO_ROOT"
    # shellcheck disable=SC2016 # write literal $PATH into /etc/profile.d/pinpoint-mise.sh
    printf '%s\n' 'export PATH="/usr/local/share/mise/shims:/usr/local/bin:$PATH"'
  } >"$profile_script"
  chmod 644 "$profile_script"

  source_line='[ -r /etc/profile.d/pinpoint-mise.sh ] && . /etc/profile.d/pinpoint-mise.sh'
  append_line_once "/etc/bash.bashrc" "$source_line"
  prepend_line_once "/root/.bashrc" "$source_line"

  skill_home="${HOME:-/root}"
  skill_uid=""
  skill_gid=""
  if [ -n "$repo_uid" ] && [ "$repo_uid" != "0" ]; then
    owner_home="$(awk -F: -v uid="$repo_uid" '$3 == uid {print $6; exit}' /etc/passwd || true)"
    if [ -n "$owner_home" ] && [ -d "$owner_home" ]; then
      skill_home="$owner_home"
      skill_uid="$repo_uid"
      skill_gid="$repo_gid"
    fi
    if [ -n "$owner_home" ] && [ -f "$owner_home/.bashrc" ]; then
      prepend_line_once "$owner_home/.bashrc" "$source_line"
    fi
    chown -R "${repo_uid}:${repo_gid}" "$pnpm_config_store_dir"
    if [ -d "$REPO_ROOT/node_modules" ]; then
      chown -R "${repo_uid}:${repo_gid}" "$REPO_ROOT/node_modules"
    fi
    if [ -d "$REPO_ROOT/.husky/_" ]; then
      chown -R "${repo_uid}:${repo_gid}" "$REPO_ROOT/.husky/_"
    fi
    if [ -f "$REPO_ROOT/.git/config" ]; then
      chown "${repo_uid}:${repo_gid}" "$REPO_ROOT/.git/config"
    fi
    if [ "$created_env_local" -eq 1 ]; then
      chown "${repo_uid}:${repo_gid}" "$REPO_ROOT/.env.local"
    fi
  fi
  install_spec_driven_skill "$skill_home" "$skill_uid" "$skill_gid"
else
  install_spec_driven_skill "$HOME"
fi
