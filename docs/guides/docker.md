# Running Manta in Docker

Status: **built, tried only on the machine it was written on** (see "What was checked"). Design and decisions:
[ADR 0016](../decisions/0016-container-image.md). The project ships **only the image**: no `docker compose` file, no Docker Hub.

You need Docker. Nothing else: Node, pnpm, nginx, `git`, `claude` and `codex` are in the image.

## Build and run

```
docker build -t manta .
docker run -d --name manta \
  -p 127.0.0.1:7777:7777 \
  -v manta-data:/data \
  -v "$HOME/projects:/work" \
  -v "$HOME/.claude:/home/node/.claude" \
  -v "$HOME/.codex:/home/node/.codex" \
  manta
```

- **`-p 127.0.0.1:7777:7777`**: publish the port on this computer's loopback only. Never `-p 7777:7777`: that opens it to the network.
  To reach Manta from a phone, run `tailscale serve` **on the host**, pointing at `127.0.0.1:7777`, and tell the container the name
  with `-e MANTA_PUBLIC_URL=https://<name>.<tailnet>.ts.net -e MANTA_HTTPS=1` (as in [the phone guide](phone.md)).
- **`manta-data`** is Manta's home (`/data`): the event log, the token (mode 0600), the keys. Keep it; deleting it forgets every run.
- **`/work`** is where your repositories are. Add a project from the UI with its path **inside the container** (`/work/my-repo`).
- **Agent credentials** (`~/.claude`, `~/.codex`) are mounted at run time, never built into the image. They are your logins, and the
  agents act with them: mount only what you mean to. Instead of a mount you can pass a key, `-e ANTHROPIC_API_KEY=...`, and
  put it in an env file you do not commit (`--env-file`). The container's user is `node` (uid 1000); on Linux, if your user is
  another id, run with `--user "$(id -u):$(id -g)"` and a writable `HOME` so files in `/work` are yours.

## Sign in

```
docker exec manta node apps/mantad/src/launch.ts login
```

prints a link that signs your browser in (it contains the token: do not share it).

## The published image

When the owner pushes a version tag (`vX.Y.Z`), a workflow builds the image and pushes it to `ghcr.io/nadezhdkov/manta` (tags `X.Y.Z`,
`X.Y` and `sha-<commit>`; `linux/amd64` only). **That has not happened yet**, so today you build it yourself as above. The repository is
private, so the package is private: `docker login ghcr.io` with a GitHub token that may read packages, then `docker pull`.

## What agents see of the environment

An agent gets a short allowlist of the daemon's environment (`PATH`, `HOME`, locale, proxy and certificate variables,
`ANTHROPIC_*`, `CLAUDE_*`, `OPENAI_*`, `CODEX_*`, `SSH_AUTH_SOCK`), not all of it. To let it see more, name the variables
(a name ending in `*` is a prefix):

```
docker run ... -e MANTA_AGENT_ENV="AWS_PROFILE,AWS_REGION,MY_TOOL_*" -e AWS_PROFILE=work ...
```

`GITHUB_TOKEN`, `GH_TOKEN` and every `MANTA_SECRET_*` are never passed, even if named there. The same applies outside Docker.

## Stop, update, remove

`docker stop manta` (the daemon stops its agents and terminals on `SIGTERM`). To update: `docker build -t manta .` again, then
`docker rm -f manta` and `docker run` as above; `manta-data` keeps your history. `docker rm -f manta && docker volume rm manta-data` removes everything.

## What the container does and does not give you

- The daemon is on loopback inside the container; **nginx** listens on the container's interface (`MANTA_BIND=0.0.0.0`, allowed only
  with nginx) and checks the `Host`, the token and the rate, as on the host (ADR 0007, 0016).
- It is **not a sandbox against an agent**: an agent still acts with the container user's rights over everything you mounted,
  including `/work` and the credentials. Mount what you would give that agent on the host.
- `MANTA_HOME` and the token are private (0700, 0600), also inside the volume.

## What was checked

See the pull request that added this guide: the size, build times and the checks run are recorded there from real output. Not checked:
Docker on macOS or Windows, `linux/arm64`, a real agent run inside the container, a phone through `tailscale serve`.
