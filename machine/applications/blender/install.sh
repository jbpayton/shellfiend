#!/bin/sh
# Blender, with the tool server "MCP for Blender" and its add-on. Each download is pinned.
set -eu
apt-get update
apt-get install -y --no-install-recommends xz-utils libxkbcommon0 libxi6 libxxf86vm1 libxfixes3 libxrender1 libsm6 libxext6 libx11-6
rm -rf /var/lib/apt/lists/*

curl -fsSL -o /tmp/blender.tar.xz https://download.blender.org/release/Blender5.3/blender-5.3.1-linux-x64.tar.xz
echo "32949925325bb85ee4273ea4c05841aa7abad81c5549c1543409f6824bc182fe  /tmp/blender.tar.xz" | sha256sum -c -
mkdir -p /opt/blender
tar -xJf /tmp/blender.tar.xz -C /opt/blender --strip-components=1
rm /tmp/blender.tar.xz
# For work with no window ("blender -b"). On a display with no monitor, Blender works with OpenGL only.
printf '#!/bin/sh\nexec /opt/blender/blender --gpu-backend opengl "$@"\n' > /usr/local/bin/blender
chmod 755 /usr/local/bin/blender

# The tool server, and the add-on for Blender that comes in the same package.
python3 -m venv /opt/blender-mcp
/opt/blender-mcp/bin/pip install --no-cache-dir mcp-for-blender==2.5.2
mkdir -p /opt/blender-addons
cp /opt/blender-mcp/lib/python3*/site-packages/blender_mcp/bundled/addon.py /opt/blender-addons/blender_mcp.py
