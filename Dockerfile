# The Demiurge and the cockpit in one image. The Demiurge makes the machines of the agents itself, with the Docker
# of the host: it needs the Docker socket and the docker command, not a Docker of its own.
FROM node:24-bookworm-slim AS cockpit
WORKDIR /build/ui
COPY ui/package.json ui/package-lock.json ./
RUN npm ci
COPY ui/ ./
RUN npm run build

# Python and numpy are for the engine of the associative memory stores (memory_service/).
FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates tar openssl python3 python3-numpy && rm -rf /var/lib/apt/lists/*
COPY --from=docker:27-cli /usr/local/bin/docker /usr/local/bin/docker
WORKDIR /shellfiend
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server/ server/
COPY machine/ machine/
COPY proxy/ proxy/
COPY memory_service/ memory_service/
COPY docs/WORDS.md docs/WORDS.md
COPY --from=cockpit /build/ui/dist ui/dist
# Git is run on repositories that belong to the user of the host, whatever user this container runs as.
RUN git config --system --add safe.directory '*'
ENV NODE_ENV=production
CMD ["node", "--disable-warning=ExperimentalWarning", "server/main.ts"]
