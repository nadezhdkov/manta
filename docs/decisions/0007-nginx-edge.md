# 0007: nginx is the edge; the daemon keeps its own token check

Status: accepted (owner, 2026-12-08: put an nginx in front to centralise, taking auth and other work off the daemon).

## Context

[Architecture overview](../architecture/overview.md) put authentication, rate limiting and the static UI inside the
gateway of `mantad`. The owner asked for nginx in front instead, so the daemon carries less of that work and one
well-known piece faces the network (the phone reaches it through `tailscale serve`, [ADR 0004](0004-mobile-pwa-first.md)).

## Decision

1. **`mantad` starts and stops nginx as a child process** (one process tree). The config is written on every start to
   `<home>/nginx/nginx.conf` (mode 0600: it holds the token) and nginx runs unprivileged with its pid, logs and temp
   files under `<home>/nginx/`. It is not a system service and needs no root.
2. **nginx listens on the public port** (`MANTA_PORT`, default 7777, `127.0.0.1` only). The daemon moves to a **random
   loopback port** behind it.
3. **What nginx does:** closes connections for any `Host` that is not `127.0.0.1`, `localhost` or one named in
   `MANTA_HOSTS` (a Tailscale name); rejects a request without the bearer token before it reaches Node (the token is
   also accepted as `?token=` on the event stream only); limits requests per address (30 a second, burst 60) and
   connections per address; limits bodies to 64 KiB; keeps event streams unbuffered; adds security headers; hides its
   version; logs without query strings or the `Authorization` header. It serves the static web UI. Without nginx the
   daemon serves the same files itself, with the same types, CSP and cache rules (`apps/mantad/src/web.ts`).
4. **What stays in the daemon:** the token check (constant time), strict validation, the Policy Engine, and every
   decision about what a request may do. The daemon behind nginx has no per-address rate limiting, because every request
   comes from nginx's address; in direct mode (below) it does it itself.
5. **The editor** (`/code/<workspace>/`, ADR 0003) is passed through without the token check: the daemon checks its own
   cookie there. nginx keeps the client's `Host`, allows WebSocket upgrades, does not buffer, and gives the path a larger
   request budget (a workbench loads hundreds of files).
6. **`MANTA_NGINX`**: `auto` (default) uses nginx when it is on `PATH` (or at `MANTA_NGINX_BIN`) and otherwise serves
   directly on `127.0.0.1` with a warning; `on` refuses to start without nginx; `off` serves directly.

**Device tokens (M1 #9).** A paired phone's token (`mdt_` and 64 hex) cannot be known to nginx, which only has the
daemon's token in its configuration: nginx checks that shape and lets the daemon look the token up by its hash. So at
the edge a phone's token is only a format check; the real decision, revocation included, is the daemon's. `/api/pair`
is the one call without a token (the code is its credential): POST only, a 1 KB body, six tries a minute per address
(behind `tailscale serve` every client shares one address, which is the point), and the daemon burns every code after
five wrong ones.

## Why the token is checked twice

Moving authentication *entirely* to nginx would make the daemon trust whoever reaches its port. That port is loopback,
but loopback is shared with every other user and program on the machine, and with a browser that a web page can point
at `127.0.0.1`. The daemon's own check keeps [rule 6](../architecture/overview.md) true even if nginx is down,
misconfigured or bypassed. nginx's check is the cheap first filter; the daemon's is the authority. Failures are not
counted apart at the edge: the token has 256 bits, so guessing it is not the risk, and the general rate limit bounds
the load.

## Alternatives

- **Daemon only (what #13 had).** Fewer pieces, but TLS, `Host` filtering, buffering rules and static files all stay
  hand-written in Node.
- **Caddy.** Simpler configuration and automatic TLS, but not installed here, and the owner asked for nginx.
- **nginx as the only check.** Rejected above.

## Consequences

- 🟢 One hardened piece faces the network; Node sees only authenticated, size-limited, rate-limited requests.
- 🟢 Direct mode keeps working without nginx, so nothing is lost where it is not installed.
- 🟡 **nginx is a new tool.** It is not bundled and not downloaded: the owner installs it (`nginx` 1.30 was used). The
  edge tests skip when it is absent; the CI image has nginx today, so they run there (seen on the PR that added them),
  but a change of image would skip them silently.
- 🟡 The token is in `nginx.conf` (0600, in the 0700 home) and, for event streams, in nginx's error log if a request to
  the daemon fails. Do not copy `<home>/nginx/` anywhere.
- 🟡 No TLS yet: the edge is loopback, and Tailscale encrypts the rest of the way. A LAN bind with its own certificate
  is a later decision.
