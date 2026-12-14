# syntax=docker/dockerfile:1
#
# Manta in a container (ADR 0016). Three stages that matter: `prod` (production dependencies, with `node-pty` compiled), `web`
# (the built web UI) and `runtime` (what runs: no compilers, no dev dependencies, no tests, no docs).
#
#   docker build -t manta .
#   docker run -d --name manta -p 127.0.0.1:7777:7777 -v manta-data:/data -v "$PWD/..:/work" manta
#
# Secrets never go into a layer, an ARG or an ENV: agent credentials are mounted or passed at run time (docs/guides/docker.md).

# Pinned by tag and digest. To update: pull the new tag, read its digest (`docker inspect --format '{{index .RepoDigests 0}}'`), change it here.
ARG NODE_IMAGE=node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8
ARG PNPM_VERSION=12.11.2
# The agent programs (ADR 0016, option A). Exact versions: a new one is a reviewed change.
ARG CLAUDE_CODE_VERSION=2.1.346
ARG CODEX_VERSION=0.177.4

# --- the toolchain, only in the build stages ---
FROM ${NODE_IMAGE} AS build-base
ARG PNPM_VERSION
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g pnpm@${PNPM_VERSION} \
 && npm cache clean --force
WORKDIR /app

# --- production dependencies of the daemon (node-pty is compiled here) ---
FROM build-base AS prod
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --prod --filter "@manta/mantad..." \
 # node-pty ships prebuilt binaries for macOS and Windows only; on Linux it uses the one compiled above (build/Release).
 && find node_modules/.pnpm -maxdepth 4 -type d -path "*/node-pty/prebuilds" -prune -exec rm -rf {} +

# --- the web UI ---
FROM build-base AS web
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter "@manta/web..." \
 && pnpm --filter @manta/web build

# --- the agent programs, with exact versions ---
FROM ${NODE_IMAGE} AS agents
ARG CLAUDE_CODE_VERSION
ARG CODEX_VERSION
RUN npm install -g --prefix /opt/agents "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" "@openai/codex@${CODEX_VERSION}" \
 && npm cache clean --force

# --- what runs ---
FROM ${NODE_IMAGE} AS runtime
RUN apt-get update \
 && apt-get install -y --no-install-recommends git nginx tini ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir /data \
 && chown node:node /data
COPY --from=agents /opt/agents /opt/agents
WORKDIR /app
COPY --chown=root:root package.json pnpm-workspace.yaml ./
COPY --from=prod /app/node_modules ./node_modules
COPY --from=prod /app/apps/mantad ./apps/mantad
COPY --from=prod /app/packages ./packages
COPY flows ./flows
COPY --from=web /app/apps/web/dist ./apps/web/dist

# MANTA_BIND=0.0.0.0 is the container's own interface; it is allowed only because nginx is on (the daemon refuses it otherwise).
# Publish the port on loopback only: -p 127.0.0.1:7777:7777.
ENV NODE_ENV=production \
    PATH=/opt/agents/bin:$PATH \
    MANTA_HOME=/data \
    MANTA_PORT=7777 \
    MANTA_BIND=0.0.0.0 \
    MANTA_NGINX=on \
    MANTA_TAILSCALE=off
VOLUME /data
EXPOSE 7777
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:7777/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["tini", "--"]
CMD ["node", "apps/mantad/src/main.ts"]
