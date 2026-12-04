#!/bin/bash
# Install a stronger runtime in Docker, for the machines of Shellfiend. Run it with sudo:
#
#   sudo bash machine/install_a_stronger_runtime.sh gvisor     about 60 MB. No virtual machine: a kernel in user space.
#   sudo bash machine/install_a_stronger_runtime.sh kata       about 1 GB to get. A small virtual machine. Needs KVM.
#
# What it changes on this computer:
#   - gvisor: the package "runsc" from the package source of gVisor.
#     kata:   the release of Kata Containers in /opt/kata.
#   - /etc/docker/daemon.json gets one entry in "runtimes". The file as it was is kept beside it with the date.
#   - Docker reads its configuration again (reload). Containers that run are not stopped.
#
# Shellfiend does not use the runtime until you choose it, and it makes a check machine first.
set -euo pipefail

which="${1:-}"
[ "$(id -u)" = 0 ] || { echo "Run this with sudo."; exit 1; }
[ "$(uname -m)" = x86_64 ] || { echo "This script is for x86_64. For other computers, see the install pages of gVisor and Kata Containers."; exit 1; }

add_to_docker() {  # name, json of the entry
  mkdir -p /etc/docker
  [ -f /etc/docker/daemon.json ] && cp -p /etc/docker/daemon.json "/etc/docker/daemon.json.before-$1-$(date +%Y%m%d-%H%M%S)"
  python3 - "$1" "$2" <<'PY'
import json, os, sys
path = "/etc/docker/daemon.json"
config = json.load(open(path)) if os.path.exists(path) and open(path).read().strip() else {}
config.setdefault("runtimes", {})[sys.argv[1]] = json.loads(sys.argv[2])
open(path, "w").write(json.dumps(config, indent=2) + "\n")
PY
  systemctl reload docker
  sleep 2
  docker info --format '{{json .Runtimes}}' | grep -q "\"$1\"" && echo "Docker now has the runtime \"$1\"." || { echo "Docker does not show the runtime \"$1\". See: journalctl -u docker"; exit 1; }
}

case "$which" in
  gvisor)
    curl -fsSL https://gvisor.dev/archive.key | gpg --dearmor --yes -o /usr/share/keyrings/gvisor-archive-keyring.gpg
    echo "deb [arch=amd64 signed-by=/usr/share/keyrings/gvisor-archive-keyring.gpg] https://storage.googleapis.com/gvisor/releases release main" > /etc/apt/sources.list.d/gvisor.list
    apt-get update -o Dir::Etc::sourcelist=sources.list.d/gvisor.list -o Dir::Etc::sourceparts=- -o APT::Get::List-Cleanup=0
    apt-get install -y runsc
    add_to_docker runsc "{\"path\": \"$(command -v runsc)\"}"
    ;;
  kata)
    [ -e /dev/kvm ] || { echo "There is no /dev/kvm. Kata Containers needs KVM."; exit 1; }
    command -v zstd >/dev/null || apt-get install -y zstd
    version="${KATA_VERSION:-4.4.0}"
    file="$(mktemp -d)/kata.tar.zst"
    echo "Getting Kata Containers $version (about 1 GB)…"
    curl -fL --progress-bar -o "$file" "https://github.com/kata-containers/kata-containers/releases/download/$version/kata-static-$version-amd64.tar.zst"
    zstd -dc "$file" | tar -x -C /
    rm -f "$file"
    [ -x /opt/kata/bin/containerd-shim-kata-v2 ] || { echo "The release did not put containerd-shim-kata-v2 in /opt/kata/bin."; exit 1; }
    ln -sf /opt/kata/bin/containerd-shim-kata-v2 /usr/local/bin/containerd-shim-kata-v2
    add_to_docker kata '{"runtimeType": "/opt/kata/bin/containerd-shim-kata-v2"}'
    ;;
  *)
    echo "Say which: gvisor or kata."; sed -n 2,13p "$0"; exit 1 ;;
esac
echo "Then, in Shellfiend, choose the runtime for new machines. Shellfiend makes a check machine with it first."
