---
name: manta-docker
description: Build, optimise and publish Manta's container image the Manta way (small, reproducible, non-root, no secrets, measured). Use when writing or changing a Dockerfile, .dockerignore or image publishing for this repository, or when asked to shrink the image or speed up its build.
---

# Manta container image

The goal is to run Manta without installing anything but Docker, with an image that is **small, reproducible and safe**, and
whose size and build time are **measured, not guessed**. Nothing here is built yet: the decision comes first.

## 0. Before any file

- **An ADR first** (`docs/decisions/`, next number), because the image changes how the architecture rules apply. It must
  answer, with what is true today:
  - **Rule 6 (loopback).** `mantad` binds `127.0.0.1` (`HOST` in `apps/mantad/src/daemon.ts`). Inside a container a published
    port never reaches a loopback-only process, so the daemon needs a bind address setting. Keep the default loopback; in the
    image, bind the container's interface and publish only as `-p 127.0.0.1:7777:7777` (or reach it through Tailscale). The token
    still guards it.
  - **Agents.** `claude` and `codex` are the owner's programs with the owner's login. Either install them in the image and pass
    credentials at run time (a mounted file or environment variable; never in a layer, `ARG` or image `ENV`), or keep agents out
    of the image. Rule 4 (secrets from the keychain, redacted) has no OS keychain in a container: say what replaces it.
  - **Workspaces.** Projects and their git worktrees live on the host: bind-mount them and `MANTA_HOME` (the event log and the
    token, mode 0600) as volumes, with matching user ids so files are not owned by root.
  - **The edge.** `mantad` can start an `nginx` in front of itself (`MANTA_NGINX*`, ADR 0007): decide whether the image carries
    nginx or runs without it.
  - **The terminal and git.** The image needs `git` and a shell, and `node-pty` is compiled on install (a C++ toolchain, make and
    Python) so the toolchain lives in a build stage only.
- **Ask the owner** before adding any tool (a linter, a scanner), changing a CI workflow, or publishing an image: each is outward
  facing or changes the rules (`safety.md`). Never `docker push` on your own.

## 1. Shape of the Dockerfile

- **Multi-stage.** `deps` (toolchain + `pnpm fetch`/install) → `web` (`make web-build`, the only build step) → `runtime`
  (no compilers, no dev dependencies, no tests, no docs). Copy only what runs: the TypeScript sources the daemon runs directly
  (Node ≥ 24, no build outside `apps/web`), production `node_modules`, `apps/web/dist`, `flows/`.
- **Base image.** A Debian `-slim` Node 24 image (glibc) rather than Alpine: `node-pty` and the language server are native, and musl is
  a risk to measure, not assume. Pin the tag **and** the digest (`node:24-slim@sha256:…`), and say how it is updated. A
  distroless base has no shell, and Manta spawns shells and `git`.
- **Layer order for the cache.** Copy `pnpm-lock.yaml`, `pnpm-workspace.yaml` and the `package.json` files first, install, *then*
  copy sources, so editing code does not reinstall. Use `RUN --mount=type=cache,target=<pnpm store>` for the package store.
  `pnpm install --frozen-lockfile` (the project's rule); `--prod` in the runtime stage (or `pnpm deploy`).
- **`.dockerignore`** (it is a size and a secrets control): `.git`, `node_modules`, `**/dist` except what a stage copies,
  `apps/desktop` (Tauri, Rust, `target/`), `docs`, `*.md` not needed, any `.env*`, `~/.manta`-like data, editor and OS files.
  Check `docker build` context size in the build output.
- **Runtime.** A non-root user with a fixed uid; `tini` or `docker run --init` as pid 1 so child processes (agents, shells) are
  reaped; `HEALTHCHECK` on `/health`; `STOPSIGNAL SIGTERM` (the daemon stops adapters and terminals on close); one process per
  container; no `latest` in `FROM`; `ENV` only for non-secrets (`NODE_ENV=production`).
- **Secrets.** None in the build context, `ARG`, `ENV` or any layer (`docker history` shows them). A build that needs a private
  registry uses a build secret mount.
- Fewer layers is not the goal; **fewer bytes in the final stage** and **a stable cache** are.

## 2. Measure, always

Record before and after, in the pull request, from real output:
- `docker image ls` (size), `docker history --no-trunc <image>` (which layer is big), build time cold and warm
  (`docker build --no-cache` vs a second build after touching one source file), and the build-context size.
- Start it and prove it works: `/health` answers, the Web UI loads, a terminal opens, `git` works in a mounted project, and it
  runs as non-root. "It built" is not "it works".
- Set a **size budget** in the ADR once there is a first number, and keep it in the pull request template's checks only if the
  owner agrees. Never write a size, a percentage or a speedup into a document that was not measured.
- Optional tools (`hadolint`, `dive`, `trivy`/`grype`, `docker scout`) are suggestions: name them, say what each would catch,
  and wait for the owner's yes before adding any to the repository or CI.

## 3. Publishing (only when the owner asks)

- Registry: **GHCR** (`ghcr.io/<owner>/manta`), chosen by the owner (ADR 0016); Docker Hub is not planned and there is no
  `docker compose` file: the project ships only the image. Confirm the image name before the first push.
- Tags: the release version and the commit; never only `latest`. Build for `linux/amd64` and `linux/arm64` with `buildx`, and attach
  provenance and an SBOM where the registry supports it. Nothing releases or deploys automatically (rule 7): a human triggers it.
- The workflow that builds and pushes is a CI change: it needs the owner's approval and its own pull request.

## 4. Change checklist

`make verify` passes · `docker build` from a clean checkout works · measured numbers are in the pull request · no secret in
`docker history` · runs non-root · `docs/` says what is built and what is not (honest status) · ADR written or updated.
