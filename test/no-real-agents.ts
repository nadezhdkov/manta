// Adapted from Navarch (test/no-real-agents.ts, MIT, same owner).
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll } from "vitest";

/**
 * Vitest setup: tests must never reach a real agent CLI, which would spend the operator's quota. Stubs with the
 * agents' command names go first on PATH and fail loudly; tests use fake CLIs by absolute path instead. Provider keys
 * are removed so no test can reach a paid API either.
 *
 * `secret-tool` too: a test must not read the operator's keychain (provider keys, the GitHub token); `tailscale` reads
 * the operator's tailnet; `docker` and `podman` would pull images and start containers.
 */
const AGENT_COMMANDS = ["claude", "gemini", "agy", "codex", "copilot", "opencode", "kilo", "grok", "ollama", "secret-tool", "tailscale", "docker", "podman"];

/**
 * Every temp directory a test file makes lives under one root that is removed when the file ends. Tests call
 * `tmpdir()` when they need a directory, so pointing TMPDIR here (child processes inherit it) keeps hundreds of
 * `manta-*` directories from piling up in /tmp.
 */
const dir = mkdtempSync(join(tmpdir(), "manta-test-"));
process.env.TMPDIR = dir;
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
for (const name of AGENT_COMMANDS) {
  const stub = join(dir, name);
  writeFileSync(stub, `#!/bin/sh\necho "test tried to run the real ${name} CLI; use a fake CLI" >&2\nexit 127\n`);
  chmodSync(stub, 0o755);
}
process.env.PATH = `${dir}${delimiter}${process.env.PATH ?? ""}`;
for (const key of ["OPENCODE_API_KEY", "OPENROUTER_API_KEY", "GEMINI_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "COPILOT_GITHUB_TOKEN", "XAI_API_KEY"]) delete process.env[key];
// git may only reach local repositories: a push, push check or clone aimed at the real GitHub fails at once.
process.env.GIT_ALLOW_PROTOCOL = "file";
