#!/usr/bin/env bash
# ci-runner.sh — switch the Bazzite CI runner from the Mac (PP-4k0).
#
#   ci-runner on          start taking CI runs (merge queue first)
#   ci-runner off         stop taking new runs, finish the ones already there, then stop
#   ci-runner off --now   stop at once: cancel its runs, re-run PR runs on GitHub-hosted
#                         runners; an in-flight merge-queue PR leaves the queue
#   ci-runner prs on|off  take Tim's own PR runs when Bazzite is otherwise idle (default on)
#   ci-runner status      leases, service state, recent log
#   ci-runner vmlogs [N]  saved consoles of VMs that died early: list, or print the Nth newest
#   ci-runner deploy      copy this directory to Bazzite and install the supervisor
#                         (takes effect at the next ci-runner on)
#   ci-runner image       rebuild the runner VM image on Bazzite
#   ci-runner game [on|now|off]  game mode: show it, wind down (5 min), stop all now, or end it
#   ci-runner control     install or restart the control service (page, game mode, sampler)
#
# Game mode stops the runner and crabbox's Docker so Tim can play. While it is on,
# `on` refuses. Agents never switch it off: ask Tim, who uses http://bazzite:8099.
#
# Off never blocks CI: as soon as the lease is withdrawn, new runs go to
# ubuntu-latest. See scripts/bazzite-runner/README.md.
set -euo pipefail

repo=advacar-dev/PinPoint
host=${BAZZITE_HOST:-bazzite}
control="http://${BAZZITE_CONTROL_HOST:-bazzite}:8099"
game_flag=.local/state/bazzite-ci/game-mode  # relative to Bazzite's home, where ssh starts

refuse_in_game_mode() {
  # shellcheck disable=SC2029  # the flag path expands on Bazzite, on purpose
  if ssh "$host" "test -e $game_flag"; then
    echo "Bazzite is in game mode: Tim is playing. Ask Tim to switch it off at $control;" >&2
    echo "never switch it off yourself." >&2
    exit 3
  fi
}

case "${1:-status}" in
  on)
    refuse_in_game_mode
    ssh "$host" 'rm -f /etc/ghrunner/app/drain && systemctl start gh-runner.service'
    echo "Bazzite runner on."
    ;;
  off)
    if [ "${2:-}" = "--now" ]; then
      ssh "$host" 'systemctl stop gh-runner.service'
      echo "Bazzite runner stopped."
      exit 0
    fi
    ssh "$host" 'touch /etc/ghrunner/app/drain'
    echo "Draining: no new runs; finishing the ones already on Bazzite (up to 20 min)."
    echo "Ctrl-C leaves it draining in the background; 'ci-runner off --now' stops at once."
    ssh "$host" 'while systemctl is-active --quiet gh-runner.service; do sleep 5; done'
    echo "Bazzite runner off."
    ;;
  prs)
    case "${2:-}" in
      on) ssh "$host" 'rm -f /etc/ghrunner/app/prs-off' ;;
      off) ssh "$host" 'touch /etc/ghrunner/app/prs-off' ;;
      *) echo "usage: ci-runner prs on|off" >&2; exit 2 ;;
    esac
    echo "PR runs on Bazzite: $2"
    ;;
  deploy)
    here="$(cd "$(dirname "$0")" && pwd)"
    ssh "$host" 'mkdir -p ~/gh-runner/host'
    # Files only: running the tests leaves a __pycache__ directory here.
    files=()
    for f in "$here"/*; do [ -f "$f" ] && files+=("$f"); done
    scp -q "${files[@]}" "$host:gh-runner/host/"
    if ssh "$host" 'test -w /etc/ghrunner/app'; then
      scp -q "$here/supervisor.py" "$host:/etc/ghrunner/app/supervisor.py"
    else
      echo "Not installed yet: ssh -t bazzite-lan 'sudo bash ~/gh-runner/host/install.sh'"
      exit 0
    fi
    echo "Deployed. Restart to load it: ci-runner off && ci-runner on"
    echo "Unit, firewall or polkit changes also need: ssh -t bazzite-lan 'sudo bash ~/gh-runner/host/install.sh'"
    ;;
  image)
    here="$(cd "$(dirname "$0")" && pwd)"
    playwright=$(sed -n 's/.*@playwright\/test@\([0-9][0-9.]*\)).*/\1/p' "$here/../../pnpm-lock.yaml" | head -1)
    supabase=$(sed -n 's/^supabase = "\([0-9][0-9.]*\)"$/\1/p' "$here/../../mise.toml")
    # shellcheck disable=SC2029 # the versions are read here, on the Mac, on purpose
    ssh "$host" "bash ~/gh-runner/host/build-golden.sh $playwright $supabase"
    ;;
  vmlogs)
    if [ -z "${2:-}" ]; then
      ssh "$host" 'ls -lt /var/log/ghrunner/vm-logs | head -21'
    else
      case "$2" in *[!0-9]*) echo "usage: ci-runner vmlogs [N]" >&2; exit 2 ;; esac
      # Runner output and kernel messages, without the routine systemd lines.
      # shellcheck disable=SC2029  # N is checked numeric and meant to expand here
      ssh "$host" "f=\$(ls -t /var/log/ghrunner/vm-logs/*.log | sed -n '${2}p'); echo \"== \$f\";
        tr -d '\\r' < \"\$f\" | grep -a -v -E '^\\[  OK  \\]|^ +(Starting|Stopping|Unmounting|Mounting) '"
    fi
    ;;
  game)
    case "${2:-}" in
      on | now | off)
        # Ending game mode, or cutting the wind-down short, is Tim's call: it
        # needs an answer typed at a terminal, which agent shells do not have.
        if [ "$2" != on ]; then
          if ! { printf 'Type yes to %s game mode: ' "$([ "$2" = off ] && echo end || echo stop everything in)" >/dev/tty &&
            read -r answer </dev/tty; } 2>/dev/null || [ "$answer" != yes ]; then
            echo "ci-runner game $2 needs Tim at a terminal. Agents: ask Tim." >&2
            exit 3
          fi
        fi
        case "$2" in
          on) body='{"on": true}' ;;
          now) body='{"on": true, "now": true}' ;;
          off) body='{"on": false}' ;;
        esac
        curl -fsS -X POST -H 'Content-Type: application/json' -H 'X-Bazzite-Control: 1' \
          --data "$body" "$control/api/game-mode" >/dev/null
        echo "Game mode $2."
        ;;
      "")
        curl -fsS "$control/api/state" | python3 -c 'import json, sys
s = json.load(sys.stdin)
gm = s["game_mode"]
phase = "off" if not gm else "on" if gm["stopped"] else "winding down"
print("game mode:", phase + (" (" + gm["reason"] + ")" if gm else ""))
print("steam:", ", ".join(a["name"] + (" (not a game)" if a["ignored"] else "") for a in s["apps"]) or "nothing running")
r = s["runner"]
print("runner:", ("draining" if r["draining"] else "on") if r["active"] else "off")
print("docker:", "on" if s["docker"]["active"] else "off")'
        ;;
      *) echo "usage: ci-runner game [on|now|off]" >&2; exit 2 ;;
    esac
    ;;
  control)
    ssh "$host" 'mkdir -p ~/.config/systemd/user \
      && install -m 0644 ~/gh-runner/host/ci-control.service ~/.config/systemd/user/ \
      && systemctl --user daemon-reload \
      && systemctl --user enable ci-control.service \
      && systemctl --user restart ci-control.service \
      && systemctl --user is-active ci-control.service'
    echo "Control page: $control"
    ;;
  status)
    printf 'merge-queue lease: %s\n' "$(gh variable get BAZZITE_LEASE --repo "$repo" 2>/dev/null || echo unset)"
    printf 'PR lease: %s\n' "$(gh variable get BAZZITE_PR_LEASE --repo "$repo" 2>/dev/null || echo unset)"
    ssh "$host" 'printf "service: %s\n" "$(systemctl is-active gh-runner.service)";
      journalctl -u gh-runner.service -n 8 --no-pager -o cat 2>/dev/null'
    ;;
  *)
    sed -n '2,21p' "$0" >&2
    exit 2
    ;;
esac
