import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findServer } from "./server-path.ts";

/**
 * Language servers for the editor (ADR 0013, E5): one TypeScript server per workspace, started when the owner opens a
 * TypeScript or JavaScript file, stopped after it has been idle. The browser never talks to the server: it asks the daemon
 * for a few typed operations (open, change, diagnostics, hover, completion, definition) with workspace-relative paths, the
 * daemon builds the URIs, and answers with workspace-relative paths again, so nothing the page sends can name a file outside
 * the workspace and nothing the server says is passed on as an instruction (architecture rules 1, 4 and 5).
 */

export type LspErrorCode = "unsupported" | "not_installed" | "start_failed" | "timeout" | "server_error" | "too_large";
export class LspError extends Error {
  readonly code: LspErrorCode;
  constructor(code: LspErrorCode, message: string) {
    super(message);
    this.name = "LspError";
    this.code = code;
  }
}

export type LspDiagnostic = { line: number; character: number; endLine: number; endCharacter: number; severity: "error" | "warning" | "info" | "hint"; message: string; code?: string };
export type LspCompletion = { label: string; detail?: string; kind?: string; insert: string };
export type LspLocation = { path: string; line: number; character: number };

export type LspHostOptions = {
  /** Stop a workspace's server after this long with no request. Default 10 minutes. */
  idleMs?: number;
  /** How long a request may wait for an answer. Default 20 seconds (the first one loads the whole project). */
  requestTimeoutMs?: number;
  /** The server executable; default: the one in the `typescript` package. */
  exe?: string;
  /** What the server is started with. Default `--lsp --stdio`. */
  args?: readonly string[];
  /** Called for each start and stop, so the daemon can record them as events. */
  onEvent?: (type: "lsp.started" | "lsp.stopped", payload: Record<string, unknown>) => void;
};

const MAX_TEXT = 256 * 1024;
const MAX_COMPLETIONS = 100;
const MAX_HOVER = 4000;
const LANGUAGES: Record<string, string> = { ts: "typescript", mts: "typescript", cts: "typescript", tsx: "typescriptreact", js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascriptreact" };
const SEVERITY = ["error", "error", "warning", "info", "hint"] as const;
const KINDS: Record<number, string> = { 2: "method", 3: "function", 4: "function", 5: "property", 6: "variable", 7: "class", 8: "interface", 9: "namespace", 10: "property", 12: "constant", 13: "enum", 14: "keyword", 15: "text", 21: "constant", 22: "class", 25: "type" };

/** The language id for a file name, or null when the server does not handle it. */
export function languageIdOf(path: string): string | null {
  const dot = path.lastIndexOf(".");
  return dot > 0 && !path.slice(dot).includes("/") ? (LANGUAGES[path.slice(dot + 1).toLowerCase()] ?? null) : null;
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };
type Session = { proc: ChildProcessWithoutNullStreams; root: string; rootReal: string; docs: Map<string, { version: number; text: string }>; pending: Map<number, Pending>; nextId: number; buf: Buffer; idle: ReturnType<typeof setTimeout>; ready: Promise<void>; stopping: boolean };

export class LspHost {
  private readonly sessions = new Map<string, Session>();
  private readonly starting = new Map<string, Promise<Session>>();
  private readonly opts: Required<Pick<LspHostOptions, "idleMs" | "requestTimeoutMs">> & LspHostOptions;

  constructor(options: LspHostOptions = {}) {
    this.opts = { idleMs: 10 * 60_000, requestTimeoutMs: 20_000, ...options };
  }

  /** Workspaces that have a running server. */
  running(): string[] {
    return [...this.sessions.keys()];
  }

  // --- operations (paths are workspace-relative and already cleaned by the caller) ---

  async open(workspaceId: string, root: string, path: string, text: string): Promise<void> {
    const s = await this.session(workspaceId, root, path);
    this.checkText(text);
    const uri = this.uriOf(s, path);
    // A file opened twice is opened afresh: the editor may have reloaded it from disk.
    if (s.docs.has(path)) this.notify(s, "textDocument/didClose", { textDocument: { uri } });
    s.docs.set(path, { version: 1, text });
    this.notify(s, "textDocument/didOpen", { textDocument: { uri, languageId: languageIdOf(path)!, version: 1, text } });
  }

  async change(workspaceId: string, root: string, path: string, text: string): Promise<void> {
    const s = await this.session(workspaceId, root, path);
    this.checkText(text);
    const known = s.docs.get(path);
    if (!known) return this.open(workspaceId, root, path, text);
    const version = known.version + 1;
    s.docs.set(path, { version, text });
    this.notify(s, "textDocument/didChange", { textDocument: { uri: this.uriOf(s, path), version }, contentChanges: [{ text }] });
  }

  async close(workspaceId: string, path: string): Promise<void> {
    const s = this.sessions.get(workspaceId);
    if (!s || !s.docs.delete(path)) return;
    this.notify(s, "textDocument/didClose", { textDocument: { uri: this.uriOf(s, path) } });
  }

  async diagnostics(workspaceId: string, root: string, path: string): Promise<LspDiagnostic[]> {
    const s = await this.session(workspaceId, root, path);
    const out = (await this.call(s, "textDocument/diagnostic", { textDocument: { uri: this.uriOf(s, path) } })) as { items?: Array<Record<string, any>> } | null;
    return (out?.items ?? []).slice(0, 200).map((d) => ({
      line: d.range?.start?.line ?? 0, character: d.range?.start?.character ?? 0, endLine: d.range?.end?.line ?? 0, endCharacter: d.range?.end?.character ?? 0,
      severity: SEVERITY[d.severity ?? 1] ?? "error", message: String(d.message ?? "").slice(0, 2000), ...(d.code !== undefined ? { code: String(d.code) } : {}),
    }));
  }

  async hover(workspaceId: string, root: string, path: string, line: number, character: number): Promise<string | null> {
    const s = await this.session(workspaceId, root, path);
    const out = (await this.call(s, "textDocument/hover", { textDocument: { uri: this.uriOf(s, path) }, position: { line, character } })) as { contents?: unknown } | null;
    const text = hoverText(out?.contents).trim();
    return text ? text.slice(0, MAX_HOVER) : null;
  }

  async completion(workspaceId: string, root: string, path: string, line: number, character: number): Promise<LspCompletion[]> {
    const s = await this.session(workspaceId, root, path);
    const out = (await this.call(s, "textDocument/completion", { textDocument: { uri: this.uriOf(s, path) }, position: { line, character } })) as { items?: Array<Record<string, any>> } | Array<Record<string, any>> | null;
    // The server lists every name in scope (thousands); what the person has typed so far narrows it before it is cut.
    const typed = (s.docs.get(path)?.text.split("\n")[line] ?? "").slice(0, character).match(/[\w$]*$/)?.[0]?.toLowerCase() ?? "";
    const all = (Array.isArray(out) ? out : (out?.items ?? [])).filter((i) => !typed || String(i.filterText ?? i.label ?? "").toLowerCase().includes(typed));
    const items = [...all.filter((i) => String(i.label ?? "").toLowerCase().startsWith(typed)), ...all.filter((i) => !String(i.label ?? "").toLowerCase().startsWith(typed))];
    return items.slice(0, MAX_COMPLETIONS).map((i) => ({
      label: String(i.label ?? "").slice(0, 200), ...(i.detail ? { detail: String(i.detail).slice(0, 200) } : {}), ...(KINDS[i.kind] ? { kind: KINDS[i.kind]! } : {}),
      insert: String(i.insertText ?? i.textEdit?.newText ?? i.label ?? "").slice(0, 500),
    })).filter((i) => i.label);
  }

  /** Where a name is defined, inside the workspace only (the standard library and other packages are not opened). */
  async definition(workspaceId: string, root: string, path: string, line: number, character: number): Promise<LspLocation[]> {
    const s = await this.session(workspaceId, root, path);
    const out = (await this.call(s, "textDocument/definition", { textDocument: { uri: this.uriOf(s, path) }, position: { line, character } })) as unknown;
    const list = (Array.isArray(out) ? out : out ? [out] : []) as Array<Record<string, any>>;
    const places: LspLocation[] = [];
    for (const l of list.slice(0, 20)) {
      const uri: unknown = l.targetUri ?? l.uri;
      const pos = (l.targetSelectionRange ?? l.range)?.start;
      if (typeof uri !== "string" || !uri.startsWith("file:")) continue;
      let file: string;
      try {
        file = realpathSync(fileURLToPath(uri));
      } catch {
        continue;
      }
      const rel = relative(s.rootReal, file);
      if (!rel || rel.startsWith("..") || rel.split(sep).includes("node_modules")) continue;
      places.push({ path: rel.split(sep).join("/"), line: pos?.line ?? 0, character: pos?.character ?? 0 });
    }
    return places;
  }

  /** Stops one workspace's server, if it has one. */
  async stop(workspaceId: string, reason: "idle" | "shutdown" | "user" | "exited" = "user"): Promise<boolean> {
    const s = this.sessions.get(workspaceId);
    if (!s) return false;
    await this.end(workspaceId, s, reason);
    return true;
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.sessions.entries()].map(([id, s]) => this.end(id, s, "shutdown")));
  }

  // --- the process ---

  private checkText(text: string): void {
    if (Buffer.byteLength(text) > MAX_TEXT) throw new LspError("too_large", "this file is too large for the language server");
  }

  private uriOf(s: Session, path: string): string {
    return pathToFileURL(join(s.rootReal, ...path.split("/"))).href;
  }

  private async session(workspaceId: string, root: string, path: string): Promise<Session> {
    if (!languageIdOf(path)) throw new LspError("unsupported", "the language server handles TypeScript and JavaScript files");
    let s = this.sessions.get(workspaceId);
    if (!s) {
      let starting = this.starting.get(workspaceId);
      if (!starting) {
        starting = this.start(workspaceId, root).finally(() => this.starting.delete(workspaceId));
        this.starting.set(workspaceId, starting);
      }
      s = await starting;
    }
    await s.ready;
    clearTimeout(s.idle);
    s.idle = this.idleTimer(workspaceId, s);
    return s;
  }

  private idleTimer(workspaceId: string, s: Session): ReturnType<typeof setTimeout> {
    const t = setTimeout(() => void this.end(workspaceId, s, "idle"), this.opts.idleMs);
    t.unref();
    return t;
  }

  private async start(workspaceId: string, root: string): Promise<Session> {
    const exe = this.opts.exe ?? (await findServer());
    if (!exe) throw new LspError("not_installed", "the TypeScript language server is not installed (the `typescript` package)");
    const rootReal = realpathSync(root);
    let proc: ChildProcessWithoutNullStreams;
    try {
      // No shell; the project's own environment is not passed on beyond what the server needs to run.
      proc = spawn(exe, [...(this.opts.args ?? ["--lsp", "--stdio"])], { cwd: rootReal, stdio: ["pipe", "pipe", "pipe"], env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", USERPROFILE: process.env.USERPROFILE ?? "", SystemRoot: process.env.SystemRoot ?? "", TEMP: process.env.TEMP ?? "" } });
    } catch (err) {
      throw new LspError("start_failed", `could not start the language server: ${err instanceof Error ? err.message : String(err)}`);
    }
    const s: Session = { proc, root, rootReal, docs: new Map(), pending: new Map(), nextId: 0, buf: Buffer.alloc(0), idle: undefined as never, ready: undefined as never, stopping: false };
    this.sessions.set(workspaceId, s);
    s.idle = this.idleTimer(workspaceId, s);
    proc.stdout.on("data", (d: Buffer) => this.onData(s, d));
    proc.stderr.on("data", () => {}); // diagnostics of the server itself are not kept: they may quote the project's text
    proc.on("error", () => void this.end(workspaceId, s, "exited"));
    proc.on("exit", () => void this.end(workspaceId, s, "exited"));
    proc.stdin.on("error", () => {});
    s.ready = this.call(s, "initialize", {
      processId: process.pid, rootUri: pathToFileURL(rootReal).href, workspaceFolders: [{ uri: pathToFileURL(rootReal).href, name: "workspace" }],
      capabilities: { general: { positionEncodings: ["utf-16"] }, textDocument: { diagnostic: {}, hover: { contentFormat: ["plaintext", "markdown"] }, completion: { completionItem: { snippetSupport: false } }, definition: {} } },
    }).then(() => this.notify(s, "initialized", {}));
    s.ready.catch(() => void this.end(workspaceId, s, "exited"));
    this.opts.onEvent?.("lsp.started", { workspace_id: workspaceId });
    return s;
  }

  private async end(workspaceId: string, s: Session, reason: "idle" | "shutdown" | "user" | "exited"): Promise<void> {
    if (s.stopping) return;
    s.stopping = true;
    clearTimeout(s.idle);
    if (this.sessions.get(workspaceId) === s) this.sessions.delete(workspaceId);
    for (const p of s.pending.values()) (clearTimeout(p.timer), p.reject(new LspError("server_error", "the language server stopped")));
    s.pending.clear();
    if (s.proc.exitCode === null && s.proc.signalCode === null) {
      s.proc.kill();
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => (s.proc.kill("SIGKILL"), resolve()), 2000);
        t.unref();
        s.proc.once("exit", () => (clearTimeout(t), resolve()));
      });
    }
    this.opts.onEvent?.("lsp.stopped", { workspace_id: workspaceId, reason });
  }

  private send(s: Session, msg: object): void {
    const body = JSON.stringify(msg);
    s.proc.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  }

  private notify(s: Session, method: string, params: object): void {
    this.send(s, { jsonrpc: "2.0", method, params });
  }

  private call(s: Session, method: string, params: object): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = ++s.nextId;
      const timer = setTimeout(() => (s.pending.delete(id), reject(new LspError("timeout", "the language server did not answer in time"))), this.opts.requestTimeoutMs);
      s.pending.set(id, { resolve, reject, timer });
      this.send(s, { jsonrpc: "2.0", id, method, params });
    });
  }

  private onData(s: Session, data: Buffer): void {
    s.buf = Buffer.concat([s.buf, data]);
    for (;;) {
      const head = s.buf.indexOf("\r\n\r\n");
      if (head < 0) return;
      const len = Number(/Content-Length: *(\d+)/i.exec(s.buf.subarray(0, head).toString("ascii"))?.[1] ?? NaN);
      if (!Number.isFinite(len) || len > 32 * 1024 * 1024) return void s.proc.kill();
      if (s.buf.length < head + 4 + len) return;
      let msg: { id?: number; method?: string; result?: unknown; error?: { message?: string } };
      try {
        msg = JSON.parse(s.buf.subarray(head + 4, head + 4 + len).toString("utf8"));
      } catch {
        msg = {};
      }
      s.buf = s.buf.subarray(head + 4 + len);
      if (msg.id !== undefined && msg.method) this.send(s, { jsonrpc: "2.0", id: msg.id, result: null }); // the server asks us something: nothing to add
      else if (msg.id !== undefined) {
        const p = s.pending.get(msg.id);
        if (!p) continue;
        s.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new LspError("server_error", String(msg.error.message ?? "the language server refused").slice(0, 300)));
        else p.resolve(msg.result ?? null);
      }
    }
  }
}

function hoverText(c: unknown): string {
  if (!c) return "";
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map(hoverText).filter(Boolean).join("\n\n");
  const o = c as { value?: unknown };
  return typeof o.value === "string" ? o.value : "";
}

