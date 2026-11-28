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

COPY sf /usr/local/bin/sf
COPY sf-browser /usr/local/bin/browser
COPY profile.sh /etc/profile.d/shellfiend.sh
RUN chmod 755 /usr/local/bin/sf /usr/local/bin/browser && mkdir -p /etc/shellfiend /import /export && chmod 1777 /export

CMD ["sleep", "infinity"]
