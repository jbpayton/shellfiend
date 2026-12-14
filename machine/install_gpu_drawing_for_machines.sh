#!/bin/bash
# Optional. Installs the NVIDIA Container Toolkit, so that a machine of Shellfiend can use the NVIDIA GPUs of this
# computer. An application with a window (the "app" command in a machine) then draws with a GPU.
# Without it, all works, and such an application draws with the processor, which is slower.
#
# Run it with: sudo bash machine/install_gpu_drawing_for_machines.sh
# It is for Ubuntu and Debian. It adds the package source of NVIDIA and installs one package.
# It does not restart Docker when Docker is version 28 or later: Docker finds the GPUs as devices by itself.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run this with sudo."; exit 1; }
command -v nvidia-smi > /dev/null || { echo "This computer has no NVIDIA driver (nvidia-smi is not there). Nothing was installed."; exit 1; }
curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey | gpg --dearmor --yes -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
curl -fsSL https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list \
  | sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#g' \
  > /etc/apt/sources.list.d/nvidia-container-toolkit.list
apt-get update
apt-get install -y nvidia-container-toolkit
echo
if docker info 2>/dev/null | grep -q "nvidia.com/gpu=all"; then echo "Done. Docker sees the GPUs."
else echo "The package is installed, but Docker does not show the GPUs yet. Restart Docker (this stops the containers that run): sudo systemctl restart docker"; fi
