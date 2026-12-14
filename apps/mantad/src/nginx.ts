import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { delimiter, isAbsolute, join } from "node:path";
import { redact } from "@manta/contracts";
import { CSP, IMMUTABLE_CACHE, MIME_TYPES } from "./web.ts";

/**
 * The edge: an nginx that mantad starts, configures and stops. It faces the clients (the public port) and takes the
 * generic work off the daemon: it refuses unknown `Host` names, rejects requests without the token before they reach
 * Node, limits the rate of requests per address, limits bodies, and keeps event streams
 * unbuffered. The daemon behind it listens on a random loopback port and still checks the token itself, so a process
 * that reaches that port without going through nginx gets nothing (architecture rule 6, ADR 0007).
 */

export const EDGE_BODY_LIMIT = "64k";
const TOKEN = /^[0-9a-f]{32,}$/;
const HOSTNAME = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/i;
const SAFE_PATH = /^[^"\\$;{}\r\n\0]+$/;

export type EdgeConfig = {
  /** Directory nginx runs in: config, pid, logs and temp files. Mode 0700 is the caller's business (the Manta home). */
  dir: string;
  /** The port clients use. */
  port: number;
  /** The address nginx listens on: an IPv4 address, `127.0.0.1` (loopback) when not given. See `resolveBind`. */
  bind?: string;
  /** The daemon's loopback port. */
  upstreamPort: number;
  /** The daemon's bearer token: what clients must present. */
  token: string;
  /** Host names accepted besides 127.0.0.1 and localhost (a Tailscale name, for example). */
  hosts?: readonly string[];
  /** The built web UI (`apps/web/dist`). Served at `/`, with `index.html` for the app's own routes. Without it `/` is a 404. */
  webRoot?: string;
};

const quoted = (path: string): string => {
  if (!isAbsolute(path) || !SAFE_PATH.test(path)) throw new Error(`the nginx directory must be an absolute path without quotes, backslashes, $ ; { } or line breaks: ${JSON.stringify(path)}`);
  return `"${path}"`;
};

/** Is this an IPv4 loopback address (127.0.0.0/8)? */
export const isLoopbackBind = (address: string): boolean => isIPv4(address) && address.startsWith("127.");

/**
 * The address the edge listens on (`MANTA_BIND`, ADR 0016). Loopback by default. An address that faces a network (`0.0.0.0`, a LAN
 * address) is only allowed **with the edge**: the daemon on its own never listens beyond loopback (architecture rule 6), so a
 * setting that would expose it without the edge's Host, token and rate checks is refused instead of obeyed.
 */
export function resolveBind(value: string | undefined, hasEdge: boolean): string {
  const bind = value?.trim() || "127.0.0.1";
  if (!isIPv4(bind)) throw new Error(`MANTA_BIND must be an IPv4 address such as 127.0.0.1 or 0.0.0.0, got ${JSON.stringify(bind)}`);
  if (!isLoopbackBind(bind) && !hasEdge) {
    throw new Error(`MANTA_BIND=${bind} faces a network, which only the nginx edge may do (the daemon itself stays on loopback): set MANTA_NGINX=on and install nginx, or leave MANTA_BIND unset`);
  }
  return bind;
}

/** The nginx configuration text. Every value that reaches it is validated, so nothing can add directives. */
export function renderNginxConfig(c: EdgeConfig): string {
  if (!TOKEN.test(c.token)) throw new Error("the token must be at least 32 lowercase hex characters");
  for (const p of [c.port, c.upstreamPort]) if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error(`invalid port ${p}`);
  const bind = c.bind ?? "127.0.0.1";
  if (!isIPv4(bind)) throw new Error(`invalid bind address ${JSON.stringify(bind)}`);
  const hosts = ["127.0.0.1", "localhost", ...(c.hosts ?? [])];
  for (const h of hosts) if (!HOSTNAME.test(h)) throw new Error(`invalid host name ${JSON.stringify(h)}`);
  const dir = (name: string) => quoted(join(c.dir, name));
  const up = `127.0.0.1:${c.upstreamPort}`;
  // `types` wants one line per type, with every extension that has it.
  const byType = new Map<string, string[]>();
  for (const [ext, type] of Object.entries(MIME_TYPES)) byType.set(type, [...(byType.get(type) ?? []), ext]);
  const typesBlock = [...byType].map(([type, exts]) => `    ${type} ${exts.join(" ")};\n`).join("");
  const json = (status: number, error: string, message: string) => `return ${status} '{"error":"${error}","message":"${message}"}'`;
  const proxy = `
      proxy_pass http://${up};
      proxy_http_version 1.1;
      proxy_set_header Host ${up};
      proxy_set_header Connection "";
      proxy_next_upstream off;`;
  const headers = (cache: string) => `
      add_header X-Content-Type-Options nosniff always;
      add_header Referrer-Policy no-referrer always;
      add_header X-Frame-Options DENY always;
      add_header Cache-Control "${cache}" always;
      add_header Content-Security-Policy "${CSP}" always;`;
  const ui = c.webRoot
    ? `
    # The web UI: static files, no token (the app asks for it). add_header in a location drops the server's, so each
    # one repeats the set.
    location /assets/ {
      root ${quoted(c.webRoot)};
      default_type application/octet-stream;
      try_files $uri =404;${headers(IMMUTABLE_CACHE)}
    }

    location ~ /\\. { return 404; }

    location / {
      root ${quoted(c.webRoot)};
      default_type application/octet-stream;
      limit_except GET HEAD { deny all; }
      try_files $uri /index.html;${headers("no-store")}
    }`
    : `
    location / { ${json(404, "not_found", "no such route")}; }`;
  const authenticated = `
      if ($authorized = 0) { ${json(401, "unauthorized", "missing or invalid token")}; }`;

  return `# Written by mantad on every start. Do not edit: it holds the token, so it is mode 0600.
worker_processes 1;
daemon off;
pid ${dir("nginx.pid")};
error_log ${dir("error.log")} warn;

events { worker_connections 512; }

http {
  server_tokens off;

  # The types of what the UI is made of, here and not from the distribution's mime.types (its path varies). Anything
  # else is a download, never something a browser runs.
  types {
${typesBlock}  }
  map_hash_bucket_size 128; # the key "Bearer <64 hex>" does not fit the default 64
  client_body_temp_path ${dir("tmp/client")};
  proxy_temp_path ${dir("tmp/proxy")};
  fastcgi_temp_path ${dir("tmp/fastcgi")};
  uwsgi_temp_path ${dir("tmp/uwsgi")};
  scgi_temp_path ${dir("tmp/scgi")};

  # No query string and no Authorization header in the access log: the event stream accepts the token in the query.
  log_format manta '$remote_addr "$request_method $uri" $status $body_bytes_sent';
  access_log ${dir("access.log")} manta;

  limit_req_status 429;
  limit_conn_status 429;

  # Every request, per address.
  limit_req_zone $binary_remote_addr zone=edge:1m rate=30r/s;
  limit_conn_zone $binary_remote_addr zone=conns:1m;
  # Pairing a phone is rare: a few tries a minute is plenty (a location's own limit_req replaces the server's, so it names both).
  limit_req_zone $binary_remote_addr zone=pair:1m rate=6r/m;

  # A request is authorized by the Authorization header, or, on the event stream only, by ?token= (EventSource cannot
  # set headers). The token has 256 bits: guessing it is not the risk, so failures are not counted apart; the limit
  # above bounds what anyone can make nginx do.
  # A paired phone's token is checked here only for its shape (nginx does not know them); the daemon looks it up.
  map $http_authorization $auth_header_ok { default 0; "Bearer ${c.token}" 1; "~^Bearer mdt_[0-9a-f]{64}$" 1; }
  map $arg_token $auth_query_ok { default 0; "${c.token}" 1; }

  map $http_upgrade $connection_upgrade { default upgrade; "" ""; }

  # Any Host that is not named below gets its connection closed.
  server {
    listen ${bind}:${c.port} default_server;
    return 444;
  }

  server {
    listen ${bind}:${c.port};
    server_name ${hosts.join(" ")};

    client_max_body_size ${EDGE_BODY_LIMIT};
    limit_req zone=edge burst=60 nodelay;
    limit_conn conns 40;
    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy no-referrer always;
    add_header X-Frame-Options DENY always;
    add_header Cache-Control no-store always;
    default_type application/json;

    set $authorized $auth_header_ok;

    error_page 413 = @too_large;
    error_page 429 = @rate_limited;
    error_page 502 503 504 = @unavailable;
    location @too_large { ${json(413, "payload_too_large", "the body is larger than " + EDGE_BODY_LIMIT)}; }
    location @rate_limited { ${json(429, "rate_limited", "too many requests")}; }
    location @unavailable { ${json(502, "unavailable", "the daemon is not answering")}; }

    location = /health {${proxy}
    }

    # Event streams stay open for hours and must not be buffered.
    location = /api/events {
      if ($auth_query_ok = 1) { set $authorized 1; }${authenticated}${proxy}
      proxy_buffering off;
      proxy_cache off;
      gzip off;
      proxy_read_timeout 1h;
      proxy_send_timeout 1h;
    }

    # Pairing: the one API call with no token, because the phone has none yet; the code is its credential.
    location = /api/pair {
      limit_except POST { deny all; }
      client_max_body_size 1k;
      limit_req zone=edge burst=60 nodelay;
      limit_req zone=pair burst=5 nodelay;${proxy}
      proxy_read_timeout 15s;
    }

    # A photo for a prompt (ADR 0020): the one call with a larger body; the daemon checks size, type and content again.
    location = /api/attachments {
      limit_except POST { deny all; }
      client_max_body_size 6m;${authenticated}${proxy}
      proxy_read_timeout 60s;
    }

    location /api/ {${authenticated}${proxy}
      proxy_read_timeout 60s;
    }

${ui}
  }
}
`;
}

/** The nginx executable on PATH (or the given directories), if there is one. */
export function findNginx(pathEnv: string | undefined = process.env.PATH): string | undefined {
  for (const dir of (pathEnv ?? "").split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, "nginx");
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // keep looking
    }
  }
  return undefined;
}

/** nginx as a child of the daemon. */
export class Edge {
  private readonly nginx: string;
  private readonly config: EdgeConfig;
  private child: ChildProcess | undefined;
  private stderr = "";
  private exited: Promise<void> | undefined;

  constructor(nginx: string, config: EdgeConfig) {
    this.nginx = nginx;
    this.config = config;
  }

  get url(): string {
    return `http://127.0.0.1:${this.config.port}`;
  }

  /** Writes the configuration (mode 0600) and starts nginx; resolves when it answers, rejects with nginx's own message if it does not. */
  async start(timeoutMs = 8000): Promise<void> {
    const { dir } = this.config;
    for (const sub of ["", "tmp/client", "tmp/proxy", "tmp/fastcgi", "tmp/uwsgi", "tmp/scgi"]) mkdirSync(join(dir, sub), { recursive: true, mode: 0o700 });
    const conf = join(dir, "nginx.conf");
    writeFileSync(conf, renderNginxConfig(this.config), { mode: 0o600 });
    const pidFile = join(dir, "nginx.pid");
    rmSync(pidFile, { force: true }); // a stale one from an earlier run must not pass for ours
    const child = spawn(this.nginx, ["-p", dir, "-c", conf, "-e", join(dir, "error.log")], { stdio: ["ignore", "ignore", "pipe"] });
    this.child = child;
    child.stderr!.on("data", (d: Buffer) => (this.stderr = (this.stderr + d.toString()).slice(-4000)));
    this.exited = new Promise((resolve) => child.once("exit", () => resolve()));
    let early: string | undefined;
    child.once("exit", (code, signal) => (early = `nginx exited (${signal ?? code}) before it answered`));
    child.once("error", (err) => (early = `nginx could not start: ${err.message}`));

    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (early) throw new Error(`${early}${this.stderr ? `: ${redact(this.stderr.trim())}` : ""}`);
      try {
        // Ready is: this child wrote its pid file (it bound the port) and the port answers. Answering alone could be
        // another nginx that already owns the port while ours is about to fail.
        if (existsSync(pidFile) && readFileSync(pidFile, "utf8").trim() === String(child.pid)) {
          const res = await fetch(`${this.url}/health`, { signal: AbortSignal.timeout(500) });
          if (res.status === 200) return;
        }
      } catch {
        // not listening yet
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    await this.stop();
    throw new Error(`nginx did not answer on ${this.url} within ${timeoutMs} ms${this.stderr ? `: ${redact(this.stderr.trim())}` : ""}`);
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM"); // fast shutdown: open event streams are closed, not waited for
    const killer = setTimeout(() => child.kill("SIGKILL"), 3000);
    await this.exited;
    clearTimeout(killer);
  }
}
