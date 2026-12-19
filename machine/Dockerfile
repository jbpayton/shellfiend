# The image every Shellfiend machine starts from. A machine is one container and one trust zone;
# workcells are Unix users created inside it at run time by the control plane.
FROM node:22-bookworm

RUN apt-get update && apt-get install -y --no-install-recommends \
      sudo ripgrep jq less procps iproute2 python3-pip python3-venv vim-tiny unzip zip tree file \
    && rm -rf /var/lib/apt/lists/*

# Debian marks the system Python as externally managed; inside a throwaway machine the cell may just pip install.
RUN printf '[global]\nbreak-system-packages = true\n' > /etc/pip.conf

# A headless Chromium for browser contexts, driven by the "browser" command below. The version is pinned.
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers
RUN npm install -g playwright@1.65.0 && npx playwright install --with-deps --only-shell chromium \
    && chmod -R a+rX /opt/playwright-browsers && rm -rf /var/lib/apt/lists/* /root/.npm

# Applications with a window, driven by the "app" command below: a display that has no monitor, a small window
# manager, a mouse and a keyboard for it, and pictures of it. VirtualGL lets an application draw with a GPU when the machine was given one. Tk is here
# so that a small program with a window works at once. An image made from this one adds the applications themselves,
# and notes for each in /usr/local/share/shellfiend/applications/<name> (see the head of sf-application).
RUN apt-get update && apt-get install -y --no-install-recommends \
      xvfb xauth xdotool openbox x11vnc imagemagick x11-utils python3-tk libgl1 libegl1 libglu1-mesa libxv1 libxtst6 \
    && if [ "$(dpkg --print-architecture)" = amd64 ]; then \
         curl -fsSL -o /tmp/virtualgl.deb https://github.com/VirtualGL/virtualgl/releases/download/3.1.5/virtualgl_3.1.5_amd64.deb \
         && echo "df3f7788ce41b182a47c0d298e5cd6d2d63579522cb41825970b7726e825485e  /tmp/virtualgl.deb" | sha256sum -c - \
         && apt-get install -y /tmp/virtualgl.deb; fi \
    && rm -rf /tmp/virtualgl.deb /var/lib/apt/lists/*
# What the NVIDIA Container Toolkit puts in a machine that was given a GPU: with "all", the libraries for drawing also.
ENV NVIDIA_DRIVER_CAPABILITIES=all

COPY sf /usr/local/bin/sf
COPY sf-browser /usr/local/bin/browser
COPY sf-application /usr/local/bin/app
COPY sf-application-tools /usr/local/lib/shellfiend/sf-application-tools
COPY sf-application-do /usr/local/lib/shellfiend/sf-application-do
COPY window_manager_for_the_display.xml /usr/local/share/shellfiend/window_manager_for_the_display.xml
COPY profile.sh /etc/profile.d/shellfiend.sh
RUN chmod 755 /usr/local/bin/sf /usr/local/bin/browser /usr/local/bin/app /usr/local/lib/shellfiend/sf-application-tools /usr/local/lib/shellfiend/sf-application-do && mkdir -p /usr/local/share/shellfiend/applications && mkdir -p /etc/shellfiend /import /export && chmod 1777 /export

CMD ["sleep", "infinity"]
