import { execFile } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { redact } from "@manta/contracts";

/**
 * Runs a project's `setup` commands (from `.manta/project.yaml`) in a worktree, once, before an agent starts.
 *
 * The commands come from the repository, so they are data until something authorises them: `authorize` is called for
 * each command and the runner never runs one it refused. The caller wires it to the Policy Engine (`cmd.exec`), which
 * keeps this package free of policy and of the event log. Commands run without a shell: the text is split on
 * whitespace, like the allowlist does, so there is no quoting, chaining or redirection. The environment is minimal
 * (no tokens), each command has a timeout, and the first one that does not succeed stops the run. Everything the
 * result carries (output, command text, skipped commands) is redacted here, so a caller can log or store it as is.
 */

export type SetupStatus = "ok" | "failed" | "timeout" | "denied" | "error";

export type SetupStep = {
  command: string;
  status: SetupStatus;
  /** Exit code when the command ran and exited. */
  code?: number;
  /** The last bytes of stdout and stderr, with secrets redacted. */
  output: string;
  durationMs: number;
};

export type SetupResult = { ok: boolean; steps: SetupStep[]; skipped: string[] };

export type SetupOptions = {
  /** The worktree. Must exist. */
  cwd: string;
  commands: readonly string[];
  /** Whether this exact command may run. A thrown error counts as a refusal. */
  authorize: (command: string) => boolean | Promise<boolean>;
  /** Per command. Default 10 minutes. */
  timeoutMs?: number;
  /** Extra variables for the commands, on top of the minimal environment. */
  env?: Readonly<Record<string, string>>;
};

export const DEFAULT_SETUP_TIMEOUT_MS = 10 * 60 * 1000;
/** How much output a step keeps. */
export const MAX_OUTPUT_BYTES = 4 * 1024;

/** Variables a setup command is given from the daemon's environment. Nothing that carries a credential by name. */
const PASSTHROUGH = ["PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "TERM"];

function minimalEnv(extra: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { CI: "1", GIT_TERMINAL_PROMPT: "0" };
  for (const name of PASSTHROUGH) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return { ...env, ...extra };
}

/** Redacts the whole text first, then keeps its tail, so a secret cut at the boundary cannot slip past a pattern. */
function tail(text: string): string {
  const safe = redact(text);
  const buf = Buffer.from(safe, "utf8");
  return buf.length <= MAX_OUTPUT_BYTES ? safe : `…${buf.subarray(buf.length - MAX_OUTPUT_BYTES).toString("utf8")}`;
}

function runOne(argv: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<Omit<SetupStep, "command" | "durationMs">> {
  return new Promise((resolve) => {
    execFile(argv[0]!, argv.slice(1), { cwd, env, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, killSignal: "SIGKILL" }, (err, stdout, stderr) => {
      const output = tail(`${stdout}${stderr}`);
      if (!err) return resolve({ status: "ok", code: 0, output });
      const e = err as NodeJS.ErrnoException & { killed?: boolean; code?: number | string };
      if (e.killed) return resolve({ status: "timeout", output });
      if (typeof e.code === "number") return resolve({ status: "failed", code: e.code, output });
      // Could not start at all (not found, not executable).
      return resolve({ status: "error", output: tail(`${e.message}\n${output}`) });
    });
  });
}

export async function runSetup(options: SetupOptions): Promise<SetupResult> {
  const { cwd, commands, authorize } = options;
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`setup directory does not exist: ${cwd}`);
  const timeoutMs = options.timeoutMs ?? DEFAULT_SETUP_TIMEOUT_MS;
  const env = minimalEnv(options.env);
  const steps: SetupStep[] = [];

  for (const [index, raw] of commands.entries()) {
    const command = raw.trim().replace(/\s+/g, " ");
    const started = Date.now();
    let allowed = false;
    try {
      allowed = command !== "" && (await authorize(command));
    } catch {
      allowed = false;
    }
    if (!allowed) {
      steps.push({ command: redact(command), status: "denied", output: "", durationMs: Date.now() - started });
      return { ok: false, steps, skipped: commands.slice(index + 1).map(redact) };
    }
    const result = await runOne(command.split(" "), cwd, env, timeoutMs);
    steps.push({ command: redact(command), ...result, durationMs: Date.now() - started });
    if (result.status !== "ok") return { ok: false, steps, skipped: commands.slice(index + 1).map(redact) };
  }
  return { ok: true, steps, skipped: [] };
}
