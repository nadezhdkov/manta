import { randomBytes } from "node:crypto";
import { accessSync, constants, statSync } from "node:fs";
import * as pty from "node-pty";

/**
 * Terminals of a workspace (M2): a shell on a pseudo-terminal that outlives the page that opened it. The host keeps the
 * last `scrollbackBytes` of output, so a page that reloads (or a second device) attaches, replays it and follows live.
 * It runs inside the daemon for now: terminals survive a reload, not a daemon restart (a separate host process is the next
 * step, as the architecture overview says).
 *
 * The shell is the owner's, in the workspace's folder, started with a small environment of its own: nothing the daemon holds
 * (its token, the editor's settings, an agent's keys) is passed down (architecture rule 4).
 */

export type TerminalInfo = { id: string; workspace_id: string; cwd: string; cols: number; rows: number; created_at: string; exited: boolean };
export type TerminalChunk = { seq: number; data: string };
export type TerminalExit = "user" | "exited" | "shutdown";

export class TerminalError extends Error {
  readonly code: "unknown_terminal" | "too_many" | "bad_size" | "spawn_failed";
  constructor(code: "unknown_terminal" | "too_many" | "bad_size" | "spawn_failed", message: string) {
    super(message);
    this.code = code;
  }
}

export type TerminalOptions = {
  /** The shell to run. Default: `$SHELL`, else `/bin/sh`. */
  shell?: string;
  args?: string[];
  /** Output kept for a page that attaches late. Default 256 KiB. */
  scrollbackBytes?: number;
  /** Open terminals per workspace. Default 8. */
  maxPerWorkspace?: number;
  /** Called when a terminal ends (the process exited, it was closed, or the host stopped). */
  onClosed?: (info: TerminalInfo, reason: TerminalExit) => void;
};

/** The only variables a terminal inherits. */
const KEEP_ENV = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "SHELL"];

type Live = {
  info: TerminalInfo;
  proc: pty.IPty;
  chunks: TerminalChunk[];
  size: number;
  seq: number;
  listeners: Set<(c: TerminalChunk) => void>;
  closing: TerminalExit | null;
};

export const clampSize = (cols: number, rows: number): { cols: number; rows: number } => {
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 1 || cols > 500 || rows > 200) throw new TerminalError("bad_size", `a terminal is 2-500 columns by 1-200 rows, got ${cols}x${rows}`);
  return { cols, rows };
};

export class TerminalHost {
  private readonly terms = new Map<string, Live>();
  private readonly opts: Required<Omit<TerminalOptions, "onClosed" | "args">> & Pick<TerminalOptions, "onClosed" | "args">;

  constructor(opts: TerminalOptions = {}) {
    this.opts = { shell: opts.shell ?? process.env.SHELL ?? "/bin/sh", scrollbackBytes: opts.scrollbackBytes ?? 256 * 1024, maxPerWorkspace: opts.maxPerWorkspace ?? 8, ...(opts.args ? { args: opts.args } : {}), ...(opts.onClosed ? { onClosed: opts.onClosed } : {}) };
  }

  open(workspaceId: string, cwd: string, cols = 80, rows = 24): TerminalInfo {
    const size = clampSize(cols, rows);
    if ([...this.terms.values()].filter((t) => t.info.workspace_id === workspaceId && !t.info.exited).length >= this.opts.maxPerWorkspace) {
      throw new TerminalError("too_many", `a workspace may have ${this.opts.maxPerWorkspace} terminals open; close one first`);
    }
    const env: Record<string, string> = { TERM: "xterm-256color", COLORTERM: "truecolor" };
    for (const k of KEEP_ENV) if (process.env[k] !== undefined) env[k] = process.env[k]!;
    // node-pty reports a shell that is missing or a folder that is gone only after the fork, as an exit: say it up front.
    try {
      accessSync(this.opts.shell, constants.X_OK);
      if (!statSync(cwd).isDirectory()) throw new Error("not a folder");
    } catch (e) {
      throw new TerminalError("spawn_failed", `could not start ${this.opts.shell} in ${cwd}: ${e instanceof Error ? e.message : String(e)}`);
    }
    let proc: pty.IPty;
    try {
      proc = pty.spawn(this.opts.shell, this.opts.args ?? [], { name: "xterm-256color", cols: size.cols, rows: size.rows, cwd, env });
    } catch (e) {
      throw new TerminalError("spawn_failed", `could not start ${this.opts.shell} in ${cwd}: ${e instanceof Error ? e.message : String(e)}`);
    }
    const info: TerminalInfo = { id: `term_${randomBytes(6).toString("hex")}`, workspace_id: workspaceId, cwd, cols: size.cols, rows: size.rows, created_at: new Date().toISOString(), exited: false };
    const live: Live = { info, proc, chunks: [], size: 0, seq: 0, listeners: new Set(), closing: null };
    this.terms.set(info.id, live);
    proc.onData((data) => this.push(live, data));
    proc.onExit(() => {
      live.info.exited = true;
      const reason = live.closing ?? "exited";
      this.terms.delete(info.id);
      for (const l of live.listeners) l({ seq: ++live.seq, data: "" }); // an empty chunk tells followers it is over
      live.listeners.clear();
      this.opts.onClosed?.({ ...info }, reason);
    });
    return { ...info };
  }

  private push(live: Live, data: string): void {
    const chunk = { seq: ++live.seq, data };
    live.chunks.push(chunk);
    live.size += Buffer.byteLength(data);
    while (live.size > this.opts.scrollbackBytes && live.chunks.length > 1) live.size -= Buffer.byteLength(live.chunks.shift()!.data);
    // One burst of output bigger than the whole allowance: keep only its tail.
    if (live.size > this.opts.scrollbackBytes && live.chunks.length === 1) {
      let data = live.chunks[0]!.data;
      while (Buffer.byteLength(data) > this.opts.scrollbackBytes) data = data.slice(Math.max(1, Math.ceil(data.length * 0.1)));
      live.chunks[0] = { seq: live.chunks[0]!.seq, data };
      live.size = Buffer.byteLength(data);
    }
    for (const l of live.listeners) l(chunk);
  }

  private get(id: string): Live {
    const t = this.terms.get(id);
    if (!t) throw new TerminalError("unknown_terminal", `no terminal ${id}`);
    return t;
  }

  list(workspaceId?: string): TerminalInfo[] {
    return [...this.terms.values()].filter((t) => !workspaceId || t.info.workspace_id === workspaceId).map((t) => ({ ...t.info }));
  }

  info(id: string): TerminalInfo {
    return { ...this.get(id).info };
  }

  write(id: string, data: string): void {
    this.get(id).proc.write(data);
  }

  resize(id: string, cols: number, rows: number): TerminalInfo {
    const t = this.get(id);
    const size = clampSize(cols, rows);
    t.proc.resize(size.cols, size.rows);
    t.info.cols = size.cols;
    t.info.rows = size.rows;
    return { ...t.info };
  }

  /**
   * Replays the output after `afterSeq` (all that is kept when it is 0 or older than what was kept), then follows live.
   * The replay is synchronous, so nothing falls between it and the live part. An empty chunk means the terminal ended.
   */
  attach(id: string, afterSeq: number, onChunk: (c: TerminalChunk) => void): () => void {
    const t = this.get(id);
    for (const c of t.chunks) if (c.seq > afterSeq) onChunk(c);
    t.listeners.add(onChunk);
    return () => void t.listeners.delete(onChunk);
  }

  close(id: string, reason: TerminalExit = "user"): void {
    const t = this.get(id);
    t.closing = reason;
    t.proc.kill();
  }

  /** Ends every terminal (the daemon is stopping) and waits for their processes to go. */
  async closeAll(): Promise<void> {
    const open = [...this.terms.values()];
    if (!open.length) return;
    await new Promise<void>((resolve) => {
      let left = open.length;
      for (const t of open) {
        t.closing = "shutdown";
        t.proc.onExit(() => {
          if (--left === 0) resolve();
        });
        t.proc.kill();
      }
      setTimeout(resolve, 3000).unref(); // a shell that ignores SIGHUP does not hold the daemon back
    });
  }
}
