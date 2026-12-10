# Bazzite CI runner

PinPoint's CI can run on Tim's Bazzite desktop in throwaway KVM virtual machines, alongside GitHub's hosted runners (PP-4k0). It exists to take load off the 20-job concurrency cap on GitHub-hosted runners, the merge queue first. Bazzite is also Tim's gaming PC, so it is off unless he turns it on, and it never blocks CI: anything it cannot take goes to `ubuntu-latest`.

## How a run reaches Bazzite

Every routed job in `.github/workflows/ci.yml` picks its runner with one expression:

- A **merge-queue** run goes to Bazzite when the repository variable `BAZZITE_LEASE` is later than the merge-group commit's time.
- One of **Tim's same-repo PR runs** goes to Bazzite when `BAZZITE_PR_LEASE` is later than the PR's update time.
- Anything else (forks, other authors, pushes, schedules) and **every re-run** goes to `ubuntu-latest`.

The supervisor on Bazzite rewrites each lease every 30 seconds with a time 90 seconds ahead, while it has room. If Bazzite crashes, reboots, loses its network, or is switched off, the lease lapses and new runs go to GitHub within 90 seconds.

Only the build, integration and E2E jobs are routed. They ask for the label `pinpoint-run-<run id>-l` and get a 4 vCPU / 8 GB VM; the supervisor still serves the bare `pinpoint-run-<run id>` label with a 2 vCPU / 3 GB VM. Detect Changes, Fast Linters and CI Gate run on `ubuntu-latest`: a VM takes about 27 seconds to boot, longer than those jobs would save on Bazzite, and Detect Changes and CI Gate sit at the start and end of every run. The supervisor registers each VM as a just-in-time runner carrying only its run's label, so a VM can take only its own run's jobs.

Room: one run at a time (`GH_RUNNER_MAX_RUNS`), on up to four VMs (`GH_RUNNER_MAX_VMS`). Every routed job uses the 4 vCPU / 8 GB size, so four VMs take 32 GB of the unit's 40 GB `MemoryMax`, and Bazzite has 8 CPU threads. Four VMs fit exactly one run's heavy jobs, so a second merge-queue entry (the queue builds two at once) finishes sooner on GitHub-hosted runners than waiting here. A PR run is admitted only while Bazzite is idle (`GH_RUNNER_PR_RUNS`) and may use every VM; `GH_RUNNER_PR_VMS` can hold some back for a merge-queue run. Merge-queue jobs start first. A run's VMs share its labels, so the supervisor starts one VM per queued job that none of the run's idle VMs will take, whichever job each VM was started for. Bazzite's own `/etc/ghrunner/app/env` overrides these defaults.

### Lease values

| Value       | Meaning                                             | Routes runs?                     |
| ----------- | --------------------------------------------------- | -------------------------------- |
| `2026-…Z`   | accepting until that time                           | yes, runs that started before it |
| `1-2026-…Z` | alive but full or draining; the time is a heartbeat | no                               |
| `0`         | off                                                 | no                               |

The comparisons are string comparisons in the workflow expression. The off and busy forms start with a digit below `2`, so they sort below every timestamp.

### When Bazzite dies mid-run

Jobs already running on a dead VM are failed by GitHub when the runner stops reporting. Jobs of a routed run that had not started yet would wait, so `.github/workflows/bazzite-watchdog.yaml` runs every five minutes on GitHub's runners while the lease is not `0`. When the heartbeat is more than three minutes old, `watchdog.py` cancels those runs. It re-runs PR runs (re-runs go to `ubuntu-latest`) and names any merge-queue PR that has to be re-queued with `gh pr merge <PR> --squash`.

## Security

- **Each job gets a fresh VM**: a copy-on-write overlay of a read-only image, deleted after the job. Nothing a job leaves behind reaches the next one.
- **VMs cannot reach the LAN, the tailnet, or Bazzite itself.** Their traffic leaves through `passt` running as the `ghrunner` user, and `ghrunner-egress.nft` rejects private, tailnet, loopback, link-local and IPv6 destinations for that user. Every reject sits behind a `meta skuid` match, so packets the kernel sends without a socket (TCP resets, ICMP errors, neighbour discovery) are never touched.
- **No credential enters a VM.** The token lives in `/etc/ghrunner/token` (root only) and reaches the supervisor through systemd's `LoadCredential`. A VM gets only its one-job JIT config.
- **The supervisor serves only allowed runs.** It cancels any queued job that asks for a self-hosted or `pinpoint-run-` label from a run it does not serve, since a PR can edit its own workflow's `runs-on`.

The token is a fine-grained PAT owned by advacar-dev, scoped to PinPoint, with Actions and Variables read/write and the organization's Self-hosted runners read/write. The org's Default runner group allows public repositories.

## Game mode and the control page

Bazzite is Tim's gaming PC. A control service (`control.py`, the user unit `ci-control.service`) runs on it and serves a page at `http://bazzite:8099`, bound to Bazzite's Tailscale address only, with live CPU and memory charts and the **Game mode** switch. A sampler in the same service records usage every 10 seconds, split into the CI runner, crabbox (rootless Docker and its SSH sessions), desktop and other, and keeps seven days in `~/.local/state/bazzite-ci/usage.csv`.

- **Switching on** starts a 5-minute wind-down. Bazzite takes no new work at once: both leases close, so new runs go to GitHub, and `crabbox-slot` and `ci-runner on` refuse because the flag file `~/.local/state/bazzite-ci/game-mode` exists. Runs and crabbox jobs already there may finish. At the deadline, or as soon as nothing is left, the runner and rootless Docker stop. Stopping Docker also stops the `remote` Supabase dev stacks that Mac worktrees use.
- **End everything now** on the page, or `ci-runner game now`, skips the wait. A merge-queue run still on Bazzite is cancelled and its PR leaves the queue; PR runs are re-run on GitHub-hosted runners.
- **A Steam game switches it on by itself.** The service reads Steam's `logs/gameprocess_log.txt`, which tracks every app Steam launches, native, Proton or added to Steam. Apps that are not games (Discord) get a **Not a game** button on the page. Switching game mode off while a game runs keeps it off until that game ends.
- **It switches itself off** 15 minutes after the last Steam game ends (`CI_CONTROL_AUTO_OFF_MIN`, 0 to stay on). Switched on by hand with no Steam game, for a non-Steam game or a long job, it stays on until switched off. Switching off brings back only what was running before game mode: a runner already stopped with `ci-runner off` stays stopped.
- **Agents never switch it off.** They ask Tim. `ci-runner game` shows the state without changing it; `ci-runner game off` and `game now` ask for a typed `yes` at a terminal, which agent shells do not have.

The service is a user unit, so it starts at boot only because Bazzite has lingering on (`loginctl enable-linger froeht`). The page's writes need the `X-Bazzite-Control` header and a request to one of Bazzite's own names, so another site open in a browser on the tailnet cannot flip the switch. Settings go in `~/.config/bazzite-ci/env` on Bazzite: `CI_CONTROL_WIND_DOWN_MIN`, `CI_CONTROL_AUTO_OFF_MIN`.

## Operating it (from the Mac)

```bash
bash scripts/bazzite-runner/ci-runner.sh on            # start taking runs
bash scripts/bazzite-runner/ci-runner.sh off           # take no new runs, finish the ones there, stop
bash scripts/bazzite-runner/ci-runner.sh off --now     # stop at once; queued merge-queue PRs leave the queue
bash scripts/bazzite-runner/ci-runner.sh prs on|off    # whether Tim's PR runs may use idle capacity
bash scripts/bazzite-runner/ci-runner.sh status
bash scripts/bazzite-runner/ci-runner.sh vmlogs [N]   # consoles of VMs that died early; N prints the Nth newest
bash scripts/bazzite-runner/ci-runner.sh game [on|now|off]   # game mode: show it (agents), or switch it (Tim)
bash scripts/bazzite-runner/ci-runner.sh control      # install or restart the control service
bash scripts/bazzite-runner/ci-runner.sh deploy        # copy this directory to Bazzite, install the supervisor
bash scripts/bazzite-runner/ci-runner.sh image         # rebuild the VM image now, with main's versions
```

`off` withdraws both leases at once, so new runs go to GitHub immediately; draining only finishes what is already on Bazzite (up to 20 minutes). The VM image keeps itself current. `ci-image.timer` runs `image_update.py` every morning at 05:00. It rebuilds the image when GitHub's latest runner release, main's Playwright version (`pnpm-lock.yaml`) or main's Supabase CLI version (`mise.toml`) differs from what the image holds, or when the image is two weeks old, which picks up Ubuntu's security updates. Just-in-time runners cannot update themselves, and GitHub stops sending jobs to runner releases that are too old, so an image left alone eventually stops taking jobs; those jobs then run on GitHub-hosted runners. The image holds the Docker images that the pinned Supabase CLI starts, so Setup Supabase downloads nothing; after a CLI bump, jobs download the new images until the next rebuild. Game mode builds nothing and stops a build in progress. The control page and `ci-runner status` show the image's versions, its age and the last check; `ci-runner image` rebuilds at once.

## Files

| File                                                             | Where it lives on Bazzite                                                 | Owner                    |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------ |
| `supervisor.py`                                                  | `/etc/ghrunner/app/supervisor.py` (env in `app/env`)                      | froeht; runs as ghrunner |
| `gh-runner.service`, `ghrunner-egress.service`                   | `/etc/systemd/system/`                                                    | root                     |
| `ghrunner-egress.nft`                                            | `/etc/ghrunner/`                                                          | root                     |
| `50-gh-runner.rules` (polkit: froeht may start/stop the service) | `/etc/polkit-1/rules.d/`                                                  | root                     |
| `install.sh`                                                     | run once with sudo; idempotent                                            |                          |
| `build-golden.sh`, `golden-user-data.yaml.tmpl`                  | build `/var/lib/ghrunner-images/golden.qcow2` and its stamp `golden.json` | froeht                   |
| `image_update.py`, `ci-image.service`, `ci-image.timer`          | `~/gh-runner/host/`; user units in `~/.config/systemd/user/`              | froeht                   |
| `watchdog.py`                                                    | runs in `bazzite-watchdog.yaml` on GitHub                                 |                          |
| `control.py`, `control.html`, `ci-control.service`               | `~/gh-runner/host/`; user unit in `~/.config/systemd/user/`               | froeht                   |
| `ci-runner.sh`                                                   | the Mac (`bash scripts/bazzite-runner/ci-runner.sh`)                      |                          |

QEMU and xorriso come from Homebrew, so nothing is layered onto the Bazzite image. Setup from scratch: `ci-runner deploy`, then `ssh -t bazzite-lan 'sudo bash ~/gh-runner/host/install.sh'` (it asks for the token), then `ci-runner control` (the page and the daily image check), then `ci-runner image`, then `ci-runner on`.
