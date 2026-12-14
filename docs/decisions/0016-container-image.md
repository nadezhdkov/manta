# 0016: Running Manta in a container

Status: **proposed. Nothing is built: no Dockerfile, no image, no workflow.** The owner asked on 2026-12-14 to run Manta through
Docker, so there is nothing to download and install, and to publish the image. This ADR is the design the first pull request
would follow. It is checked against the code on `main` and against the [threat model](../architecture/threat-model.md); every
number is left out until it is measured (skill `manta-docker`).

## Context

Today Manta runs from a checkout: Node ≥ 24, pnpm, a C++ toolchain for `node-pty`, and optionally nginx, `tailscale`, and the
agent programs `claude` and `codex` with the owner's logins. The container should remove the first four, and be honest about the
last one.

Five facts in the code decide the design:

1. **Loopback.** `mantad` listens on `127.0.0.1` (`HOST`, `apps/mantad/src/daemon.ts`). With the nginx edge (ADR 0007) the daemon is on a
   random loopback port and **nginx** is what faces clients, with `listen 127.0.0.1:<port>` written into its configuration
   (`apps/mantad/src/nginx.ts`). In a container, a port published by Docker reaches the container's own interface, never its
   loopback, so both would be unreachable.
2. **The edge is what checks requests**: `Host` allowlist, token at the edge and in the daemon, rate and body limits. Direct mode (no
   nginx) has the daemon's own limits, but it must never face a network on its own.
3. **Agents run as the process's user, with the owner's rights**, and their credentials are the owner's (`~/.claude`, `~/.codex`,
   variables). `claude-code` is confined by a command allowlist, `codex` by an OS sandbox (`capabilities().enforcement`).
4. **State is `MANTA_HOME`**: the event log, the token (0600), the VAPID key, worktrees. Projects are git repositories on the host.
5. **Tailscale is on the host**: `tailscale serve` proxies a local port over HTTPS (ADR 0004, `tailscale.ts` only reads its status).

## Decision (proposed)

1. **A bind address, loopback by default.** A new setting `MANTA_BIND` (default `127.0.0.1`) is the address nginx listens on. The
   daemon behind it stays on its own random loopback port. **A bind other than loopback requires nginx** (`MANTA_NGINX=on`): without
   it the daemon refuses to start, so the daemon is never exposed without the edge. The image sets `MANTA_BIND=0.0.0.0` (the
   container's interface only) and `MANTA_NGINX=on`. The host publishes the port **only on loopback**: `-p 127.0.0.1:7777:7777`.
   Tailscale stays on the host and proxies that local port; the image does not carry it. A `Host` the owner uses (a tailnet name) is
   still named in `MANTA_HOSTS` or `MANTA_PUBLIC_URL`.
2. **One image, three stages**: `deps` (toolchain, `pnpm install --frozen-lockfile`) → `web` (`make web-build`) → `runtime`
   (production dependencies, the sources Node runs directly, `apps/web/dist`, `flows/`, `git`, `nginx`, a shell, no compilers).
   Base: a Debian slim Node 24 image pinned by digest (glibc, because `node-pty` and the TypeScript server are native); Alpine is
   rejected until measured, distroless because Manta spawns shells and `git`. Runs as a **non-root user**, `tini` as pid 1,
   `HEALTHCHECK` on `/health`, one process tree (`mantad` and its nginx child).
3. **State is volumes, never layers.** `MANTA_HOME` is a volume; each project is a bind mount; the user ids match the host's so files
   are not owned by root. The startup that makes the home private (`fix/home-permissions`) applies inside the container too.
4. **Agents and credentials: not in the image's layers.** Two options; the owner picks:
   - **A. The agent programs are in the image** (pinned versions, installed in the build: they are **new third-party packages**, so
     each needs the owner's approval), and their credentials arrive at run time as a read-only mount or variables.
   - **B. No agent in the image**: Manta runs, but a run cannot start an agent until one is mounted or reachable. Honest, and a
     smaller image, but of little use alone.
   Whichever is chosen, the agent's environment becomes an **allowlist** in the container (proposal 2 of the threat model): the
   denylist over the whole environment is not a boundary.
5. **Rule 4 (keychain) has no equivalent in a container.** The image reads credentials only from what the run supplies (mounts,
   variables), never stores them, and redaction applies as on the host. This is written in the image's guide, not hidden.
6. **Publishing is a person's decision.** The registry is **GHCR** (`ghcr.io/<owner>/manta`) by default, since the owner is
   signed in to GitHub; Docker Hub needs its own login and is a second step. Tags: version and commit, never only `latest`;
   `linux/amd64` and `linux/arm64` with `buildx`; provenance and an SBOM where the registry supports them. The workflow that builds
   and pushes is a CI change: it needs the owner's approval and its own pull request, and it never runs by itself on a merge to
   `main` (rule 7).
7. **Measured, not claimed.** The first pull request records the real image size, build time (cold and warm), context size and
   what each layer costs, and checks that the container starts, serves the UI, opens a terminal, runs `git` in a mounted
   project and runs as non-root. A size budget is set from that number, never before.

## Alternatives

- **Make the daemon itself listen on `0.0.0.0` in the container.** Simplest, but it removes the edge's checks from the path and
  makes "exposed without nginx" one setting away. Rejected: the bind belongs to nginx.
- **Host networking (`--network host`).** Works with loopback, but only on Linux, and it shares the host's network with the
  container. Rejected as the default.
- **Docker socket mount for isolation of agents.** An agent that can reach the Docker socket owns the host. Rejected.
- **One container per agent run** (real isolation). The strongest option against T5 of the threat model, and a separate piece of work
  (workspaces, volumes, start-up cost); not decided here.

## Not decided here

Windows and macOS file sharing performance, `docker compose` as the documented way to run it, signing images, auto-update, a
Kubernetes chart, and the options in 4 (the owner decides).

## Consequences

- 🟢 One command to run, no toolchain on the host; the bind stays loopback unless the edge is on; credentials stay out of layers.
- 🟡 The agent's confinement is unchanged: it still acts with the rights of the container user over the mounted projects. A
  container is not a sandbox against a hostile agent.
- 🟡 `nginx` and `git` are in the image, which costs size (to be measured); `node-pty` is built in a stage and copied.
- 🟡 Bind mounts of projects and the user-id match are the usual friction on macOS and Windows.
- Needs, in later pull requests: `MANTA_BIND` with its refusal and tests, the Dockerfile and `.dockerignore`, a guide in
  `docs/guides/`, and (with the owner's approval) the publishing workflow.
