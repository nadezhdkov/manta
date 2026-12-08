// Ported from Navarch (packages/verification/src/index.ts, MIT, same owner), without its container mode (Navarch ADR 0035)
// and without a shell: each check is a program and its arguments, like a setup command.
import { redact, type VerificationCheck, type VerificationReport } from "@manta/contracts";
import { commandArgv, redactedTail, runCommand } from "@manta/runner";

/**
 * Verification: runs the project's own checks in a task's workspace and turns them into a `VerificationReport`. The
 * commands come from `.manta/project.yaml` at the run's base commit, never from the workspace the agent changed.
 *
 * Whether verification may run at all is the Policy Engine's `verification.run` decision, which the caller makes before
 * calling `verify`. Checks run without a shell (the text is split on whitespace, no quoting, chaining or redirection);
 * a project that needs `a && b` declares two checks. Output is redacted line by line before it is passed on.
 */

export type CheckSpec = { name: string; run: string; required: boolean };

export type VerifySpec = {
  cwd: string;
  checks: CheckSpec[];
  /** Files the task changed, relative to the repository root. */
  changedFiles: string[];
  protectedPaths: string[];
  /** The environment of the checks: build it with `minimalEnv` from `@manta/runner` so no token reaches them. */
  env: NodeJS.ProcessEnv;
  /** Per check. */
  timeoutMs: number;
  /** Each line of a check's output, redacted, with its newline. */
  onOutput: (chunk: string) => void;
  signal?: AbortSignal;
};

/** How much of a check's output the report keeps. */
const TAIL_CHARS = 500;

export async function verify(spec: VerifySpec): Promise<VerificationReport> {
  const checks: VerificationCheck[] = [];
  const blocking: string[] = [];
  const warnings: string[] = [];

  for (const check of spec.checks) {
    if (spec.signal?.aborted) break;
    spec.onOutput(`--- verify: ${redact(check.name)}: ${redact(check.run)}\n`);
    const started = Date.now();
    const result = await runCommand(commandArgv(check.run), {
      cwd: spec.cwd,
      env: spec.env,
      timeoutMs: spec.timeoutMs,
      onLine: (line) => spec.onOutput(`${redact(line)}\n`),
      ...(spec.signal ? { signal: spec.signal } : {}),
    });
    const outputTail = redactedTail(result.output.trim().replace(/\s+/g, " "), TAIL_CHARS);
    checks.push({
      name: check.name,
      command: redact(check.run),
      required: check.required,
      exit_code: result.code,
      duration_ms: Date.now() - started,
      output_tail: outputTail,
    });
    if (result.code === 0) continue;
    const how =
      result.spawnError !== undefined
        ? `could not be started (${redact(result.spawnError)})`
        : result.timedOut
          ? `timed out after ${Math.round(spec.timeoutMs / 1000)}s and was killed`
          : result.aborted || result.code === null
            ? "was killed (cancel or signal)"
            : `exited with ${result.code}`;
    const line = `\`${redact(check.run)}\` ${how}${outputTail ? `: ${outputTail}` : ""}`;
    if (check.required) blocking.push(`${check.name}: ${line}`);
    else warnings.push(`${check.name} (optional): ${line}`);
  }

  if (spec.signal?.aborted && !blocking.length) blocking.push("verification was cancelled");
  if (!spec.checks.length) warnings.push("unverified: the project defines no verify commands (.manta/project.yaml)");
  for (const file of spec.changedFiles) {
    if (spec.protectedPaths.some((pattern) => matchesPath(pattern, file))) warnings.push(`protected path changed: ${file}`);
  }
  return { checks, passed: blocking.length === 0, blocking_failures: blocking, warnings };
}

/**
 * Gitignore-like matching: `*` and `?` stay within a path segment, a segment that is exactly `**` matches any number of
 * segments (at the end of a pattern, one or more), and a pattern without a slash matches the file name at any depth.
 *
 * Done without a regular expression: the paths come from what the agent wrote, and a pattern with several `**` turned
 * into a regex backtracks polynomially on a long path. This takes time proportional to segments times pattern segments.
 */
export function matchesPath(pattern: string, path: string): boolean {
  const anchored = pattern.includes("/") ? pattern.replace(/^\//, "") : `**/${pattern}`;
  const p = anchored.split("/");
  const s = path.split("/");
  // matches[i][j]: pattern segments i.. match path segments j..
  const matches: boolean[][] = Array.from({ length: p.length + 1 }, () => new Array<boolean>(s.length + 1).fill(false));
  matches[p.length]![s.length] = true;
  for (let i = p.length - 1; i >= 0; i--) {
    for (let j = s.length; j >= 0; j--) {
      if (p[i] === "**") {
        matches[i]![j] = i === p.length - 1 ? j < s.length : matches[i + 1]![j]! || (j < s.length && matches[i]![j + 1]!);
      } else {
        matches[i]![j] = j < s.length && matchSegment(p[i]!, s[j]!) && matches[i + 1]![j + 1]!;
      }
    }
  }
  return matches[0]![0]!;
}

/** `*` (any run of characters) and `?` (one character) within one path segment, by greedy matching with one backtrack point. */
function matchSegment(pattern: string, text: string): boolean {
  let pi = 0;
  let ti = 0;
  let star = -1;
  let mark = 0;
  while (ti < text.length) {
    const c = pattern[pi];
    if (c === "*") {
      star = pi++;
      mark = ti;
    } else if (pi < pattern.length && (c === "?" || c === text[ti])) {
      pi++;
      ti++;
    } else if (star >= 0) {
      pi = star + 1;
      ti = ++mark;
    } else {
      return false;
    }
  }
  while (pattern[pi] === "*") pi++;
  return pi === pattern.length;
}
