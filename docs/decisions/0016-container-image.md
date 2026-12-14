# 0016: Running Manta in a container

Status: **accepted by the owner on 2026-12-14 for the image, option A for the agents and GHCR as the registry; built so far: `MANTA_BIND` (decision 1) and the `Dockerfile` with `.dockerignore` (decisions 2 to 5, measured below). The publishing workflow (decision 6) is written (`.github/workflows/docker.yml`); its publish job has never run.** The owner asked to run Manta through
Docker, so there is nothing to download and install, and to publish the image. The owner also chose to keep **only the Docker image** in the project: no `docker compose` file, no Docker Hub. This ADR is the design the first pull request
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
4. **Agents and credentials: not in the image's layers.** **Option A, chosen by the owner (2026-12-14): the agent programs are in the
   image** (pinned versions, installed in the build; they are third-party packages, and the owner approved adding them for the
   image), and their credentials arrive at run time as a read-only mount or variables. (Option B, no agent in the image, was
   rejected: Manta would run but could not start an agent.)
   Whichever is chosen, the agent's environment becomes an **allowlist** in the container (proposal 2 of the threat model): the
   denylist over the whole environment is not a boundary.
5. **Rule 4 (keychain) has no equivalent in a container.** The image reads credentials only from what the run supplies (mounts,
   variables), never stores them, and redaction applies as on the host. This is written in the image's guide, not hidden.
6. **Publishing is a person's decision.** The registry is **GHCR** (`ghcr.io/<owner>/manta`), chosen by the owner, who is
   signed in to GitHub. **Docker Hub is not planned.** Tags: version and commit, never only `latest`;
   `linux/amd64` and `linux/arm64` with `buildx`; provenance and an SBOM where the registry supports them. The workflow that builds
   and pushes is a CI change: it needs the owner's approval and its own pull request, and it never runs by itself on a merge to
   `main` (rule 7).
7. **Measured, not claimed.** The first pull request records the real image size, build time (cold and warm), context size and
   what each layer costs, and checks that the container starts, serves the UI, opens a terminal, runs `git` in a mounted
   project and runs as non-root. A size budget is set from that number, never before.

## The publishing workflow (written 2026-12-14, `ci/docker-ghcr`)

`.github/workflows/docker.yml`, approved by the owner. Two jobs. **`smoke`** (a pull request that touches `Dockerfile`, `.dockerignore`,
`pnpm-lock.yaml` or the workflow; every merge into `main`; a version tag): builds the image, starts it with the port published on
loopback, waits for `healthy`, and checks that it is not root, that `/api/projects` gives 401 without a token, that `/data` is 700 and
the token 600, and that `git`, `claude` and `codex` run. **`publish`** (only a pushed tag `vX.Y.Z`, after `smoke` passes): refuses a
commit that is not on `main`, logs in to GHCR with the workflow's own `GITHUB_TOKEN`, and pushes `ghcr.io/<owner>/manta` tagged
`X.Y.Z`, `X.Y` and `sha-<commit>` (never `latest`), `linux/amd64` only, with provenance and an SBOM. Nothing publishes on a merge;
the owner creates the tag. The actions are pinned by commit SHA like the existing workflows.

Not checked: the `publish` job (it needs a real tag, and the repository is **private**, so the package will be private and a pull needs a
login with a token that may read packages); arm64 is left out because it was never built or run.

## Measured (2026-12-14, `linux/amd64`, one machine, Docker 29.10.1)

From real output of the first build, not estimates. Not measured: `linux/arm64`, other machines, a registry pull.

- **Size.** The layers add up to about 1.14 GB (`docker history`; `du` of the filesystem says 1.1 GB); `docker images` and
  `docker image inspect` report 1.6 GB for the same image, and the difference was **not investigated**. By layer: base Node image
  and Debian about 248 MB, `git` + `nginx` + `tini` 109 MB, **the agent programs 725 MB** (`claude` 305 MB and `codex` 300 MB plus a
  59 MB helper, native binaries from their packages, not reducible by us), production dependencies 62 MB, the app itself under 3 MB.
  So about 63% of the image is the two agents (option A has this price).
- **One saving found by measuring:** `node-pty` ships 58 MB of prebuilt macOS and Windows binaries that Linux never loads; the `prod`
  stage deletes them (the dependencies layer went from 122 MB to 62 MB).
- **Build time.** Cold (nothing cached, packages downloaded): 3 min 19 s. After changing one source file: 27 s. Build context: about 16 kB.
- **Checked running** (a throwaway volume and a git repository, port published on loopback): reports `healthy`; runs as `node` (uid
  1000); `/data` 700, `token` and `manta.db` 600 (the home was made private at start, as `fix/home-permissions` does); `/health` and the UI
  answer without a token, `/api/projects` gives 401 without and 200 with the token; a request with an unknown `Host` gets its connection closed;
  `docker port` shows `127.0.0.1` only; adding a project through the API works (so `git` works); `node-pty` opens a shell; `claude --version`
  and `codex --version` run; `docker stop` takes 1.3 s and exits 0 after `SIGTERM`.
- **Not checked:** a real agent run inside the container, a phone through `tailscale serve`, macOS or Windows file sharing, a run as another
  uid, the image from a registry. No size budget is set: one number from one build is not yet a budget.

## Alternatives

- **Make the daemon itself listen on `0.0.0.0` in the container.** Simplest, but it removes the edge's checks from the path and
  makes "exposed without nginx" one setting away. Rejected: the bind belongs to nginx.
- **Host networking (`--network host`).** Works with loopback, but only on Linux, and it shares the host's network with the
  container. Rejected as the default.
- **Docker socket mount for isolation of agents.** An agent that can reach the Docker socket owns the host. Rejected.
- **One container per agent run** (real isolation). The strongest option against T5 of the threat model, and a separate piece of work
  (workspaces, volumes, start-up cost); not decided here.

## Not decided here

Windows and macOS file sharing performance, signing images, auto-update, a
Kubernetes chart. (`docker compose` and Docker Hub are out of scope by the owner's choice.)

## Consequences

- 🟢 One command to run, no toolchain on the host; the bind stays loopback unless the edge is on; credentials stay out of layers.
- 🟡 The agent's confinement is unchanged: it still acts with the rights of the container user over the mounted projects. A
  container is not a sandbox against a hostile agent.
- 🟡 `nginx` and `git` are in the image, which costs size (to be measured); `node-pty` is built in a stage and copied.
- 🟡 Bind mounts of projects and the user-id match are the usual friction on macOS and Windows.
- Done: `MANTA_BIND` with its refusal and tests (`resolveBind`, `apps/mantad/src/nginx.ts`). Needs, in later pull requests: the Dockerfile and `.dockerignore`, a guide in
  `docs/guides/`, and (with the owner's approval) the publishing workflow.

## Found by running it (2026-12-14)

A real run of the `task` Flow through the API, one per agent, in a container built from `main` (details in the [guide](../guides/docker.md)):

- **`claude-code` works** in the container, with the environment allowlist ([ADR 0017](0017-central-redaction.md) for the prompt).
- **`codex` does not**, as the image is run: its OS sandbox cannot start under Docker's default settings, so it could not read the
  repository state or write a file, and the run failed. This is a gap in decision 3 above, which assumed both agents would work.

**Open, not decided:** (a) loosen the container's security options so Codex's sandbox starts, (b) run Codex without its own sandbox
inside the container and treat the container as the sandbox (this changes what its adapter declares and needs its own ADR), or (c)
keep it unsupported in the container and say so (done in the guide). A consequence to weigh: `codex` is 300 MB of the image's agent
layer (measured above), so (c) also raises the question of leaving it out of the image.
