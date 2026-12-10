#!/usr/bin/env bash
# Build the Bazzite runner's VM image and install it for new VMs (PP-4k0).
#
# Run on Bazzite as froeht:
#   build-golden.sh <playwright-version> <supabase-cli-version> [runner-version]
# From the Mac, `ci-runner image` runs it with the lockfile's Playwright version
# and mise.toml's Supabase CLI version.
#
# The image holds the Docker images that CLI version starts, so CI's Setup
# Supabase finds them instead of downloading them every job. After a Supabase
# CLI bump, CI downloads the new images until the next rebuild.
#
# image_update.py runs this daily when one of those versions moved or the image is
# two weeks old (ci-image.timer). Rebuild when Playwright, the Supabase CLI or
# Ubuntu 26.04 moves, and at least every few weeks:
# JIT runners cannot update themselves, and GitHub stops sending jobs to a
# runner release that is too old. VMs already running keep the image they
# started from; only new VMs use the new one.
set -euo pipefail

usage="usage: build-golden.sh <playwright-version> <supabase-cli-version> [runner-version]"
playwright=${1:?$usage}
supabase=${2:?$usage}
runner=${3:-$(curl -fsSL https://api.github.com/repos/actions/runner/releases/latest | jq -r .tag_name)}
runner=${runner#v}
here="$(cd "$(dirname "$0")" && pwd)"
work="${GH_RUNNER_BUILD_DIR:-$HOME/gh-runner/build}"
dest=/var/lib/ghrunner-images/golden.qcow2
base_url=https://cloud-images.ubuntu.com/resolute/current
base=resolute-server-cloudimg-amd64.img
qemu=/home/linuxbrew/.linuxbrew/bin

mkdir -p "$work"
cd "$work"
curl -fsSLO "$base_url/$base"
curl -fsSL "$base_url/SHA256SUMS" | grep " \*$base\$" | sha256sum -c -

sed -e "s/@RUNNER_VERSION@/$runner/g" -e "s/@PLAYWRIGHT_VERSION@/$playwright/g" \
  -e "s/@SUPABASE_VERSION@/$supabase/g" \
  "$here/golden-user-data.yaml.tmpl" > user-data
printf 'instance-id: golden-%s\nlocal-hostname: pinpoint-runner\n' "$(date +%s)" > meta-data
"$qemu/xorriso" -as mkisofs -quiet -V cidata -J -R -o seed.iso user-data meta-data 2>/dev/null

rm -f golden.new.qcow2
"$qemu/qemu-img" convert -O qcow2 "$base" golden.new.qcow2
"$qemu/qemu-img" resize -q golden.new.qcow2 60G
echo "building: runner $runner, Playwright $playwright, Supabase CLI $supabase"
timeout 1800 "$qemu/qemu-system-x86_64" -machine q35,accel=kvm -cpu host -smp 4 -m 8G \
  -drive file=golden.new.qcow2,if=virtio,discard=unmap \
  -drive file=seed.iso,media=cdrom,readonly=on \
  -netdev user,id=n0 -device virtio-net-pci,netdev=n0 \
  -display none -serial file:build.log -no-reboot

if ! grep -aq 'GOLDEN-42-OK' < <(tr -d '\r' < build.log); then
  echo "build failed: see $work/build.log" >&2
  exit 1
fi
cp golden.new.qcow2 "$dest.new"
mv -f "$dest.new" "$dest"
# What this image holds, for image_update.py and the control page.
printf '{"runner": "%s", "playwright": "%s", "supabase": "%s", "built": %s}\n' \
  "$runner" "$playwright" "$supabase" "$(date +%s)" > "${dest%.qcow2}.json.new"
mv -f "${dest%.qcow2}.json.new" "${dest%.qcow2}.json"
echo "installed $dest (runner $runner, Playwright $playwright, Supabase CLI $supabase)"
