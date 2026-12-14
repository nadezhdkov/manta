// Ported from Navarch (packages/adapters/kit/src/result.ts, MIT, same owner): `MANTA_*` secret names.
import type { ErrorKind, TaskResult, UsageRecord } from "@manta/contracts";
import type { CliExit } from "./process.ts";
import { retryAtFromText } from "./retry.ts";

/** Environment variables an agent never sees, even if the owner releases them with `MANTA_AGENT_ENV` and even if the allowlist covers them. */
export const DEFAULT_SCRUB_ENV = ["GITHUB_TOKEN", "GH_TOKEN", "GITHUB_PAT", "MANTA_GITHUB_TOKEN", "OPENROUTER_API_KEY"];

/** Variables with this prefix hold the daemon's own secrets; no agent or command ever gets them. */
export const VAULT_ENV_PREFIX = "MANTA_SECRET_";

/**
 * What an agent gets from the daemon's environment: these names, and nothing else. Whatever else is in the daemon's environment (a cloud
 * key, an npm token, a database URL) stays with the daemon. The owner can add more with `MANTA_AGENT_ENV`.
 * A name ending in `*` is a prefix.
 */
export const AGENT_ENV_ALLOW = [
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LANGUAGE", "LC_*", "TZ", "TERM", "COLORTERM", "TMPDIR", "TMP", "TEMP",
  "XDG_*",
  // a proxy or a private certificate authority, or the agent cannot reach its own API
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "no_proxy", "all_proxy",
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
  // the agents' own credentials and settings
  "ANTHROPIC_*", "CLAUDE_*", "OPENAI_*", "CODEX_*",
  // git over SSH
  "SSH_AUTH_SOCK",
  // Windows
  "SYSTEMROOT", "COMSPEC", "PATHEXT", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "HOMEDRIVE", "HOMEPATH",
];

/** `MANTA_AGENT_ENV="AWS_PROFILE,AWS_REGION,MY_TOOL_*"` -> names and prefixes the owner lets agents see. */
export function parseAgentEnv(value: string | undefined): string[] {
  return (value ?? "").split(/[,\s]+/).map((n) => n.trim()).filter((n) => /^[A-Za-z_][A-Za-z0-9_]*\*?$/.test(n));
}

const matches = (patterns: readonly string[], name: string): boolean =>
  patterns.some((p) => (p.endsWith("*") ? name.startsWith(p.slice(0, -1)) : name === p));

/**
 * The environment for an agent or a command: an allowlist (`AGENT_ENV_ALLOW` plus what the owner released with `MANTA_AGENT_ENV`).
 * The names in `names` and every `MANTA_SECRET_*` are removed even if something allows them; `extra` is set by the caller and is
 * added as it is, except `MANTA_SECRET_*`.
 */
export function scrubbedEnv(
  names: string[] = DEFAULT_SCRUB_ENV,
  extra: NodeJS.ProcessEnv = {},
  released: string[] = parseAgentEnv(process.env.MANTA_AGENT_ENV),
): NodeJS.ProcessEnv {
  const allowed = [...AGENT_ENV_ALLOW, ...released];
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries({ ...process.env, ...extra })) {
    if (value === undefined || name.startsWith(VAULT_ENV_PREFIX) || names.includes(name)) continue;
    if (name in extra || matches(allowed, name)) env[name] = value;
  }
  return env;
}

export function classifyError(text: string): ErrorKind {
  const t = text.toLowerCase();
  if (t.includes("budget")) return "budget_exceeded";
  if (/rate.?limit|\b429\b|overloaded|quota|resource.?exhausted|too many requests|usage limit|hit your limit|limit reached/.test(t)) {
    return "rate_limited";
  }
  if (/timeout|timed out|econnreset|econnrefused|network|socket hang up|\b50[234]\b/.test(t)) return "transient";
  return "fatal";
}

export function failed(kind: ErrorKind, message: string, summary = "", usage: UsageRecord[] = []): TaskResult {
  return { status: "failed", summary, artifacts: [], claims: [], usage, error: { kind, message } };
}

export function succeeded(summary: string, usage: UsageRecord[]): TaskResult {
  return { status: "succeeded", summary, artifacts: [], claims: [], usage };
}

/**
 * Common outcome mapping for CLI adapters. `final` is what the CLI reported at the end (if it
 * reported anything); everything else comes from the process exit.
 */
export function cliOutcome(
  cli: string,
  exit: CliExit,
  final: { ok: boolean; error?: string; summary: string; usage: UsageRecord[] } | undefined,
  lastText: string,
): TaskResult {
  const usage = final?.usage ?? [];
  if (exit.cancelled) return failed("cancelled", "cancelled by user", lastText, usage);
  if (exit.spawnError) return failed("fatal", `could not start ${cli}: ${exit.spawnError.message}`, "", usage);
  if (exit.timedOut) return failed("transient", `${cli} timed out`, lastText, usage);
  if (final?.ok && exit.code === 0) return succeeded(final.summary || lastText, usage);
  const message =
    final?.error || exit.stderr.trim().split("\n").slice(-5).join("\n") || `${cli} exited with ${exit.signal ?? `code ${exit.code}`}`;
  const result = failed(classifyError(message), message, final?.summary || lastText, usage);
  return result.error?.kind === "rate_limited" ? withRetryAt(result, retryAtFromText(`${message}\n${exit.stderr}`)) : result;
}

/** Adds the provider's reset time to a rate-limited result. */
export function withRetryAt(result: TaskResult, retryAt: string | undefined): TaskResult {
  if (!retryAt || !result.error) return result;
  return { ...result, error: { ...result.error, retry_at: retryAt } };
}

export function isMissingSession(result: TaskResult): boolean {
  const message = result.error?.message.toLowerCase() ?? "";
  return (
    result.status === "failed" &&
    /no conversation found|session.*not found|invalid session identifier|no (rollout|session|thread) found|thread.*not found/.test(message)
  );
}

/** Short human-readable form of a tool call for progress events. */
export function toolSummary(name: string, input: unknown): string {
  if (typeof input !== "object" || input === null) return name;
  const o = input as Record<string, unknown>;
  const pick = (k: string) => (typeof o[k] === "string" ? (o[k] as string) : "");
  const target = pick("file_path") || pick("path") || pick("absolute_path") || pick("pattern") || pick("command") || pick("dir_path");
  return target ? `${name} ${target.slice(0, 200)}` : name;
}
