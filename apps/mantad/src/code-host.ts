import { spawn, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import net, { type Socket } from "node:net";
import { join } from "node:path";
import { safeEqual } from "./token.ts";
import { vscodeBinary } from "./install-vscode.ts";
import { syncKeymap, type Keymap } from "./editor-keymap.ts";
import { SKIN_CSS, SKIN_FILE, injectSkin } from "./editor-skin.ts";
import { editorThemeSettings, type EditorTheme } from "./editor-theme.ts";

/**
 * The code host (ADR 0003, M1 #8): one OpenVSCode Server per open workspace, on loopback with a random port and no
 * authentication of its own, reached only through the gateway at `/code/<workspace>/`. The gateway authenticates with a
 * cookie that only this workspace's path receives; the VS Code server never sees it.
 */

export const COOKIE_NAME = "manta_code";

/**
 * Machine settings Manta gives every editor (written at each start, so a change here reaches existing workspaces):
 * the editor is a workbench inside Manta's Project tab, so no welcome page, tips, AI chat panel or update prompts.
 * Workspace Trust stays on: the folder is an agent's work, and the owner decides whether to trust it.
 */
export const EDITOR_SETTINGS = {
  "workbench.startupEditor": "none",
  "workbench.welcomePage.walkthroughs.openOnInstall": false,
  "workbench.tips.enabled": false,
  "workbench.secondarySideBar.defaultVisibility": "hidden",
  "chat.disableAIFeatures": true,
  "extensions.ignoreRecommendations": true,
  "telemetry.telemetryLevel": "off",
  "update.mode": "none",
  // Reduced chrome: the Manta shell around the editor already has the title, the tabs and the layout controls.
  "workbench.activityBar.location": "top",
  "window.commandCenter": false,
  "workbench.layoutControl.enabled": false,
  "breadcrumbs.enabled": false,
  "editor.minimap.enabled": false,
  "editor.stickyScroll.enabled": false,
  "workbench.editor.empty.hint": "hidden",
  "workbench.welcomePage.experimental.videoTutorials": "off",
  "workbench.tree.indent": 14,
  // Manta's type: JetBrains Mono when the browser has it, else the system monospace.
  "editor.fontFamily": "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
  "editor.fontSize": 13,
  "editor.lineHeight": 1.65,
  "editor.fontLigatures": false,
  "editor.cursorBlinking": "smooth",
  "editor.smoothScrolling": true,
  "editor.scrollbar.verticalScrollbarSize": 10,
  "editor.scrollbar.horizontalScrollbarSize": 10,
  "editor.padding.top": 8,
  "editor.guides.bracketPairs": false,
  "terminal.integrated.fontFamily": "'JetBrains Mono', ui-monospace, Menlo, Consolas, monospace",
  "terminal.integrated.fontSize": 13,
} as const;
export const WORKSPACE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export class CodeHostError extends Error {
  readonly code: "not_installed" | "bad_workspace" | "start_failed";
  constructor(code: CodeHostError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export type CodeHostOptions = {
  /** Where OpenVSCode Server is installed (`make vscode-install`). */
  serverDir: string;
  /** `intellij` (default): IntelliJ-like defaults and shortcuts; `vscode`: leave VS Code as it is. */
  keymap?: Keymap;
  /** Manta's home: per-workspace editor state goes under `<home>/code/`. */
  home: string;
  token: string;
  /** Mark the editor's cookie Secure: set when Manta is reached over HTTPS (`tailscale serve`). */
  secure?: boolean;
  /** An editor with no open page and no request for this long is stopped. Default 30 minutes. */
  idleMs?: number;
  startTimeoutMs?: number;
  /** Replaces the OpenVSCode executable (tests). */
  binary?: string;
  /** Called for every start and stop, to be written as events. */
  publish: (type: "code.opened" | "code.closed", payload: Record<string, unknown>) => void;
  now?: () => number;
};

type Running = {
  child: ChildProcess;
  port: number;
  /** Open WebSockets: a workbench in a browser tab keeps at least one, so an editor with sockets is not idle. */
  sockets: Set<Socket>;
  lastActivity: number;
  stopping: boolean;
};

/** What the VS Code server's terminals and extensions inherit: what a shell needs, none of the daemon's own. */
const PASS_ENV = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "SHELL", "TERM", "TZ", "TMPDIR", "XDG_RUNTIME_DIR"];

export class CodeHost {
  private readonly opts: CodeHostOptions;
  private readonly running = new Map<string, Running>();
  private readonly starting = new Map<string, Promise<void>>();
  private timer: NodeJS.Timeout | undefined;
  private readonly now: () => number;

  constructor(opts: CodeHostOptions) {
    this.opts = opts;
    this.now = opts.now ?? Date.now;
  }

  /** Where this daemon looks for the editor. */
  get serverDir(): string {
    return this.opts.serverDir;
  }

  get installed(): boolean {
    return existsSync(this.opts.binary ?? vscodeBinary(this.opts.serverDir));
  }

  isOpen(workspaceId: string): boolean {
    return this.running.has(workspaceId);
  }

  list(): string[] {
    return [...this.running.keys()];
  }

  /** The cookie value for a workspace: derived from the daemon's token, so it dies with it and needs no store. */
  cookieValue(workspaceId: string): string {
    return createHmac("sha256", this.opts.token).update(`code:${workspaceId}`).digest("hex");
  }

  /** `Set-Cookie` for the page of one workspace's editor: not readable by scripts, not sent cross-site, only under its path. */
  setCookie(workspaceId: string): string {
    return `${COOKIE_NAME}=${this.cookieValue(workspaceId)}; Path=/code/${workspaceId}/; HttpOnly; SameSite=Strict${this.opts.secure ? "; Secure" : ""}`;
  }

  authorized(workspaceId: string, cookieHeader: string | undefined): boolean {
    for (const part of (cookieHeader ?? "").split(";")) {
      const [name, ...rest] = part.trim().split("=");
      if (name === COOKIE_NAME) return safeEqual(rest.join("="), this.cookieValue(workspaceId));
    }
    return false;
  }

  /** Starts the editor of a workspace if it is not running; concurrent calls share one start. */
  /** The theme the web app last asked for; every editor started or updated after that wears it. */
  private theme: EditorTheme | undefined;

  /** Writes the editor's machine settings (Manta's defaults, and the theme if one is known). VS Code watches the file. */
  private writeSettings(workspaceId: string): void {
    const machine = join(this.opts.home, "code", workspaceId, "user", "Machine");
    mkdirSync(machine, { recursive: true, mode: 0o700 });
    const settings = { ...EDITOR_SETTINGS, ...(this.theme ? editorThemeSettings(this.theme) : {}) };
    writeFileSync(join(machine, "settings.json"), `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
  }

  /** A new theme: running editors change colour within about a second; others get it when they start. */
  setTheme(theme: EditorTheme): void {
    this.theme = theme;
    for (const id of this.running.keys()) this.writeSettings(id);
  }

  open(workspaceId: string, path: string): Promise<void> {
    if (!WORKSPACE_ID.test(workspaceId)) return Promise.reject(new CodeHostError("bad_workspace", "invalid workspace id"));
    if (this.running.has(workspaceId)) {
      this.running.get(workspaceId)!.lastActivity = this.now();
      return Promise.resolve();
    }
    let p = this.starting.get(workspaceId);
    if (!p) {
      p = this.start(workspaceId, path).finally(() => this.starting.delete(workspaceId));
      this.starting.set(workspaceId, p);
    }
    return p;
  }

  private async start(workspaceId: string, path: string): Promise<void> {
    const binary = this.opts.binary ?? vscodeBinary(this.opts.serverDir);
    if (!existsSync(binary)) throw new CodeHostError("not_installed", `the VS Code server is not installed at ${this.opts.serverDir}; run \`MANTA_VSCODE_DIR=${this.opts.serverDir} make vscode-install\` (it installs into ~/.manta/vscode when that variable is unset, which is not where this daemon looks)`);
    if (!existsSync(path) || !statSync(path).isDirectory()) throw new CodeHostError("start_failed", "the workspace folder does not exist");
    const data = join(this.opts.home, "code");
    for (const sub of ["", "extensions", `${workspaceId}`]) mkdirSync(join(data, sub), { recursive: true, mode: 0o700 });
    this.writeSettings(workspaceId);
    syncKeymap(join(data, "extensions"), this.opts.keymap ?? "intellij");
    writeFileSync(join(data, workspaceId, OWNER_FILE), `${process.pid} ${startTime(process.pid) ?? ""}\n`, { mode: 0o600 });
    const port = await freePort();
    const env: Record<string, string> = {};
    for (const key of PASS_ENV) if (process.env[key] !== undefined) env[key] = process.env[key]!;
    const args = [
      "--host", "127.0.0.1",
      "--port", String(port),
      "--without-connection-token",
      "--server-base-path", `/code/${workspaceId}`,
      "--default-folder", path,
      "--server-data-dir", join(data, workspaceId),
      "--user-data-dir", join(data, workspaceId, "user"),
      "--extensions-dir", join(data, "extensions"),
      "--telemetry-level", "off",
      "--accept-server-license-terms",
    ];
    // Its own process group, so stopping it also stops the terminals and extension hosts it started.
    const child = spawn(binary, args, { env, stdio: ["ignore", "ignore", "pipe"], detached: true });
    let stderr = "";
    child.stderr!.on("data", (d: Buffer) => (stderr = (stderr + d.toString()).slice(-2000)));
    const entry: Running = { child, port, sockets: new Set(), lastActivity: this.now(), stopping: false };
    let early: string | undefined;
    child.once("exit", (code, signal) => {
      early ??= `the VS Code server exited (${signal ?? code}) before it answered`;
      if (this.running.get(workspaceId) === entry) {
        this.running.delete(workspaceId);
        for (const s of entry.sockets) s.destroy();
        if (!entry.stopping) this.opts.publish("code.closed", { workspace_id: workspaceId, reason: "exited" });
      }
    });
    child.once("error", (err) => (early = `the VS Code server could not start: ${err.message}`));

    const deadline = Date.now() + (this.opts.startTimeoutMs ?? 30_000);
    while (Date.now() < deadline) {
      if (early) throw new CodeHostError("start_failed", `${early}${stderr ? `: ${stderr.trim().slice(-300)}` : ""}`);
      if (await answers(port, `/code/${workspaceId}/`)) {
        this.running.set(workspaceId, entry);
        this.opts.publish("code.opened", { workspace_id: workspaceId, server: "openvscode-server" });
        this.ensureTimer();
        return;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    entry.stopping = true;
    killGroup(child, "SIGKILL");
    throw new CodeHostError("start_failed", `the VS Code server did not answer within ${this.opts.startTimeoutMs ?? 30_000} ms`);
  }

  /** Stops one editor and what it started. Returns false if it was not running. */
  async close(workspaceId: string, reason: "user" | "idle" | "shutdown"): Promise<boolean> {
    const entry = this.running.get(workspaceId);
    if (!entry) return false;
    entry.stopping = true;
    this.running.delete(workspaceId);
    for (const s of entry.sockets) s.destroy();
    const gone = new Promise<void>((resolve) => (entry.child.exitCode !== null || entry.child.signalCode !== null ? resolve() : entry.child.once("exit", () => resolve())));
    killGroup(entry.child, "SIGTERM");
    const killer = setTimeout(() => killGroup(entry.child, "SIGKILL"), 3000);
    await gone;
    clearTimeout(killer);
    this.opts.publish("code.closed", { workspace_id: workspaceId, reason });
    return true;
  }

  /**
   * Stops editors a daemon that was killed (SIGKILL, power loss) left running. They are found by what only ours carry: a
   * `--server-data-dir` under `<home>/code/`. Each editor's directory also holds an `owner` file (the daemon's pid and
   * the start time of that process): an editor is an orphan only when that daemon is gone, so a live daemon's editors,
   * ours or another's on the same home, are never touched. Linux only: it reads /proc. Returns the workspaces whose
   * editor it stopped; each gets a `code.closed` event, which the killed daemon could not write.
   */
  async reapOrphans(): Promise<string[]> {
    if (process.platform !== "linux") return [];
    const root = `${join(this.opts.home, "code")}/`;
    const found = new Map<number, string>(); // pid -> workspace id
    for (const name of readdirSync("/proc")) {
      if (!/^\d+$/.test(name)) continue;
      const pid = Number(name);
      if (pid === process.pid) continue;
      try {
        if (statSync(`/proc/${pid}`).uid !== process.getuid?.()) continue;
        const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
        const at = args.indexOf("--server-data-dir");
        const dir = at >= 0 ? args[at + 1] : undefined;
        if (!dir?.startsWith(root)) continue;
        const workspaceId = dir.slice(root.length).split("/")[0]!;
        if (!WORKSPACE_ID.test(workspaceId)) continue;
        if (ownerAlive(join(root, workspaceId, OWNER_FILE))) continue;
        found.set(pid, workspaceId);
      } catch {
        // the process ended while we looked, or is not ours to read
      }
    }
    const stopped = new Set<string>();
    for (const [pid, workspaceId] of found) {
      for (const signal of ["SIGTERM", "SIGKILL"] as const) {
        try {
          process.kill(-pid, signal); // its process group: the terminals and extension hosts it started
        } catch {
          try {
            process.kill(pid, signal);
          } catch {
            break; // already gone
          }
        }
        for (let i = 0; i < 30 && existsSync(`/proc/${pid}`); i++) await new Promise((r) => setTimeout(r, 100));
        if (!existsSync(`/proc/${pid}`)) break;
      }
      stopped.add(workspaceId);
    }
    for (const id of stopped) this.opts.publish("code.closed", { workspace_id: id, reason: "exited" });
    return [...stopped];
  }

  async stopAll(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await Promise.allSettled([...this.starting.values()]);
    await Promise.all([...this.running.keys()].map((id) => this.close(id, "shutdown")));
  }

  /** Stops the editors that have been idle for too long. Public so a test can drive it with a clock. */
  async sweep(): Promise<string[]> {
    const idleMs = this.opts.idleMs ?? 30 * 60_000;
    const stale = [...this.running].filter(([, r]) => r.sockets.size === 0 && this.now() - r.lastActivity > idleMs).map(([id]) => id);
    await Promise.all(stale.map((id) => this.close(id, "idle")));
    return stale;
  }

  private ensureTimer(): void {
    if (this.timer) return;
    const every = Math.max(1000, Math.min(60_000, (this.opts.idleMs ?? 30 * 60_000) / 4));
    this.timer = setInterval(() => void this.sweep(), every);
    this.timer.unref();
  }

  /** Forwards an HTTP request to the workspace's editor. The caller has already checked the cookie. */
  proxyHttp(workspaceId: string, req: IncomingMessage, res: ServerResponse): void {
    const entry = this.running.get(workspaceId);
    if (!entry) return void jsonError(res, 404, "not_open", "the editor of this workspace is not open");
    entry.lastActivity = this.now();
    const path = (req.url ?? "/").split("?")[0]!;
    if (req.method === "GET" && path === `/code/${workspaceId}/${SKIN_FILE}`) {
      res.writeHead(200, { "content-type": "text/css; charset=utf-8", "cache-control": "no-cache", "x-content-type-options": "nosniff" });
      return void res.end(SKIN_CSS);
    }
    // The workbench page is the only HTML document: ask for it uncompressed so the skin link can be added.
    const page = req.method === "GET" && (path === `/code/${workspaceId}/` || path === `/code/${workspaceId}`);
    const headers = forwardHeaders(req.headers);
    if (page) delete headers["accept-encoding"];
    const up = http.request({ host: "127.0.0.1", port: entry.port, method: req.method, path: req.url, headers }, (r) => {
      const type = String(r.headers["content-type"] ?? "");
      if (!page || !type.startsWith("text/html") || r.headers["content-encoding"]) {
        res.writeHead(r.statusCode ?? 502, r.headers);
        return void r.pipe(res);
      }
      const chunks: Buffer[] = [];
      r.on("data", (c: Buffer) => chunks.push(c));
      r.on("end", () => {
        const body = Buffer.from(injectSkin(Buffer.concat(chunks).toString("utf8"), workspaceId));
        const out = { ...r.headers, "content-length": String(body.length) };
        delete out.etag;
        res.writeHead(r.statusCode ?? 502, out);
        res.end(body);
      });
      r.on("error", () => res.destroy());
    });
    up.on("error", () => jsonError(res, 502, "unavailable", "the editor is not answering"));
    res.on("close", () => up.destroy());
    req.pipe(up);
  }

  /** Forwards a WebSocket upgrade, then the bytes both ways. */
  proxyUpgrade(workspaceId: string, req: IncomingMessage, client: Socket, head: Buffer): void {
    const entry = this.running.get(workspaceId);
    if (!entry) return void client.end("HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\n");
    entry.lastActivity = this.now();
    const up = net.connect(entry.port, "127.0.0.1", () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      const headers = forwardHeaders(req.headers);
      for (const [k, v] of Object.entries(headers)) for (const value of Array.isArray(v) ? v : [v]) lines.push(`${k}: ${value}`);
      up.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length) up.write(head);
      client.pipe(up);
      up.pipe(client);
    });
    entry.sockets.add(client);
    const done = () => {
      entry.sockets.delete(client);
      entry.lastActivity = this.now();
      up.destroy();
      client.destroy();
    };
    up.on("error", done).on("close", done);
    client.on("error", done).on("close", done);
  }
}

/** The request's headers without our cookie: the VS Code server and its extensions never see it. */
export function forwardHeaders(headers: IncomingMessage["headers"]): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined) continue;
    if (k === "cookie") {
      const kept = (Array.isArray(v) ? v.join(";") : v).split(";").map((c) => c.trim()).filter((c) => c && !c.startsWith(`${COOKIE_NAME}=`));
      if (kept.length) out[k] = kept.join("; ");
      continue;
    }
    out[k] = v;
  }
  return out;
}

const jsonError = (res: ServerResponse, status: number, error: string, message: string): void => {
  if (res.headersSent) return void res.destroy();
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify({ error, message }));
};

const OWNER_FILE = "owner";

/** When a process started, in clock ticks since boot (field 22 of /proc/<pid>/stat): tells a pid from its reuse. */
function startTime(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  } catch {
    return undefined;
  }
}

/** Whether the daemon named in an `owner` file is still the same running process. A missing or odd file says no. */
function ownerAlive(file: string): boolean {
  try {
    const [pid, started] = readFileSync(file, "utf8").trim().split(" ");
    return !!pid && !!started && /^\d+$/.test(pid) && startTime(Number(pid)) === started;
  } catch {
    return false;
  }
}

function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (child.pid) process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

function answers(port: number, path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path, timeout: 1000 }, (res) => {
      res.resume();
      resolve((res.statusCode ?? 500) < 500);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}
