import { spawn, type ChildProcess } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { redact } from "@manta/contracts";

/**
 * Runs one program for the runner (setup commands, verification checks): given as an argument list and never through
 * a shell, in a process group of its own, so that killing it on timeout or abort also ends what it started (a
 * `pnpm test` that spawned `node`). Ported in part from Navarch (packages/runner/src/shell.ts, MIT, same owner): the
 * process group, the abort signal and the SIGTERM-then-SIGKILL kill; without `sh -c`.
 */

/** Variables a command is given from the daemon's environment. Nothing that carries a credential by name. */
export const PASSTHROUGH_ENV = ["PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "TERM"];

/** The environment of a command run for a repository: the few variables a build needs, `CI=1`, and `extra`. */
export function minimalEnv(extra: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { CI: "1", GIT_TERMINAL_PROMPT: "0" };
  for (const name of PASSTHROUGH_ENV) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return { ...env, ...extra };
}

/** Splits a command into its program and arguments the way the allowlist reads it: on whitespace, no quoting. */
export function commandArgv(command: string): string[] {
  return command.trim().split(/\s+/).filter(Boolean);
}

/** Redacts the whole text first, then keeps its last `maxBytes`, so a secret cut at the boundary cannot slip past a pattern. */
export function redactedTail(text: string, maxBytes: number): string {
  const safe = redact(text);
  const buf = Buffer.from(safe, "utf8");
  return buf.length <= maxBytes ? safe : `…${buf.subarray(buf.length - maxBytes).toString("utf8")}`;
}

export type CommandOptions = {
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  /** Called with each complete line of stdout and stderr (a last line without a newline is delivered when the command ends). */
  onLine?: (line: string) => void;
  /** Aborting stops the command. */
  signal?: AbortSignal;
  /** Time between SIGTERM and SIGKILL. Default 2 seconds. */
  killGraceMs?: number;
  /** How much of the end of the output the result keeps, in characters. Default 64 Ki. */
  keepChars?: number;
};

export type CommandResult = {
  /** The exit code; null when the command was killed (timeout, abort) or never started. */
  code: number | null;
  /** The end of stdout and stderr, as the command wrote it: redact before showing it. */
  output: string;
  timedOut: boolean;
  aborted: boolean;
  /** Why the program could not be started (not found, not executable). */
  spawnError?: string;
};

/** A line longer than this is delivered in pieces, so a program that never prints a newline cannot grow memory. */
const MAX_LINE_CHARS = 64 * 1024;

export function runCommand(argv: readonly string[], options: CommandOptions): Promise<CommandResult> {
  const [file, ...args] = argv;
  if (file === undefined || file === "") return Promise.resolve({ code: null, output: "", timedOut: false, aborted: false, spawnError: "empty command" });
  if (options.signal?.aborted) return Promise.resolve({ code: null, output: "", timedOut: false, aborted: true });
  const keepChars = options.keepChars ?? 64 * 1024;
  const killGraceMs = options.killGraceMs ?? 2_000;

  return new Promise((resolve) => {
    let timedOut = false;
    let aborted = false;
    let spawnError: string | undefined;
    let output = "";
    let finished = false;
    let force: NodeJS.Timeout | undefined;

    const child: ChildProcess = spawn(file, args, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"], detached: true });

    const terminate = () => {
      killGroup(child, "SIGTERM");
      force ??= setTimeout(() => killGroup(child, "SIGKILL"), killGraceMs);
    };

    // One decoder and one line buffer per stream, so a character or a line split across chunks stays whole.
    const stream = () => {
      const decoder = new StringDecoder("utf8");
      let pending = "";
      const emit = (line: string) => options.onLine?.(line.endsWith("\r") ? line.slice(0, -1) : line);
      return {
        write(data: Buffer) {
          const text = decoder.write(data);
          output = (output + text).slice(-keepChars);
          pending += text;
          let at: number;
          while ((at = pending.indexOf("\n")) >= 0) {
            emit(pending.slice(0, at));
            pending = pending.slice(at + 1);
          }
          while (pending.length > MAX_LINE_CHARS) {
            emit(pending.slice(0, MAX_LINE_CHARS));
            pending = pending.slice(MAX_LINE_CHARS);
          }
        },
        end() {
          const rest = decoder.end();
          if (rest) {
            output = (output + rest).slice(-keepChars);
            pending += rest;
          }
          if (pending) emit(pending);
          pending = "";
        },
      };
    };
    const out = stream();
    const err = stream();
    child.stdout?.on("data", (d: Buffer) => out.write(d));
    child.stderr?.on("data", (d: Buffer) => err.write(d));

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, options.timeoutMs);
    const onAbort = () => {
      aborted = true;
      terminate();
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(force);
      options.signal?.removeEventListener("abort", onAbort);
      out.end();
      err.end();
      resolve({
        code: signal || timedOut || aborted || spawnError !== undefined ? null : code,
        output,
        timedOut,
        aborted,
        ...(spawnError !== undefined ? { spawnError } : {}),
      });
    };
    child.on("error", (e) => {
      spawnError = e.message;
      finish(null, null);
    });
    child.on("close", (code, signal) => finish(code, signal));
  });
}

function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    // The group is already gone.
  }
}
