#!/bin/sh
# PhotoCraft, from the package of its release. The download is pinned.
set -eu
apt-get update
apt-get install -y --no-install-recommends libvulkan1 mesa-vulkan-drivers vulkan-tools
curl -fsSL -o /tmp/photocraft.deb https://github.com/storytold/photocraft/releases/download/v0.24.6/photocraft-0.24.6-linux-x86_64.deb
echo "56588294050866c4918ef84c8b50f19002ee9f34f5e8e85d787da04f6b72e1c2  /tmp/photocraft.deb" | sha256sum -c -
apt-get install -y --no-install-recommends /tmp/photocraft.deb
rm -rf /tmp/photocraft.deb /var/lib/apt/lists/*
