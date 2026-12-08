#!/usr/bin/env node
// Stand-in for `claude -p --output-format stream-json`, used by tests. Ported from Navarch
// (packages/adapters/claude-code/test/fixtures/fake-claude.mjs, MIT, same owner), keeping only the scenarios Manta uses.
// Usage: fake-claude.mjs <scenario> <state-dir> [claude args...]
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [scenario, stateDir, ...args] = process.argv.slice(2);

if (args.includes("--version")) {
  console.log("9.9.9 (Fake Claude)");
  process.exit(0);
}

const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const resume = flag("--resume");
const sessionId = resume ?? flag("--session-id") ?? "no-session";
const prompt = readFileSync(0, "utf8");
appendFileSync(join(stateDir, "calls.jsonl"), JSON.stringify({ args, cwd: process.cwd(), prompt }) + "\n");

const out = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const result = (ok, text, cost = 0.01, subtype = ok ? "success" : "error_during_execution") =>
  out({
    type: "result",
    subtype,
    is_error: !ok,
    result: text,
    total_cost_usd: cost,
    duration_ms: 5,
    session_id: sessionId,
    permission_denials: scenario === "edit" ? [{ tool_name: "Bash", tool_input: { command: "python3 check.py" } }] : [],
    modelUsage: { "fake-model": { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 5, costUSD: cost } },
  });

// Signed in to a claude.ai plan unless the test wrote another key source into the state dir.
const keySourceFile = join(stateDir, "api-key-source");
const apiKeySource = existsSync(keySourceFile) ? readFileSync(keySourceFile, "utf8").trim() : "none";
out({ type: "system", subtype: "init", session_id: sessionId, model: "fake-model", apiKeySource });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

switch (scenario) {
  case "edit": {
    out({ type: "assistant", message: { content: [{ type: "text", text: "Creating hello.txt" }] } });
    out({ type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: "hello.txt" } }] } });
    writeFileSync("hello.txt", "hello from fake claude\n");
    result(true, "Created hello.txt with a greeting.");
    break;
  }
  case "env": {
    // Records the environment the agent was started with, to prove what it can and cannot see.
    writeFileSync(join(stateDir, "env.json"), JSON.stringify(process.env));
    result(true, "Recorded the environment.");
    break;
  }
  case "slow": {
    if (resume) {
      out({ type: "assistant", message: { content: [{ type: "text", text: "Resuming" }] } });
      writeFileSync("resumed.txt", "resumed\n");
      result(true, "Resumed and finished.");
      break;
    }
    writeFileSync(join(stateDir, "started"), String(process.pid));
    out({ type: "assistant", message: { content: [{ type: "text", text: "Working slowly" }] } });
    writeFileSync("partial.txt", "partial work\n");
    await sleep(60_000);
    result(true, "Finished slowly.");
    break;
  }
  case "missing-session": {
    // `--resume` of a session that no longer exists, then a fresh start works.
    if (resume) {
      result(false, "No conversation found with session ID: " + resume);
      process.exit(1);
    }
    result(true, "Started a new session.");
    break;
  }
  case "fail":
    result(false, "something broke", 0.02);
    process.exit(1);
    break;
  case "ratelimit-once": {
    const marker = join(stateDir, "limited");
    if (!existsSync(marker)) {
      writeFileSync(marker, "1");
      result(false, "API Error: 429 rate limit exceeded", 0);
      process.exit(1);
    }
    writeFileSync("ok.txt", "ok\n");
    result(true, "Worked on the second try.");
    break;
  }
  case "limit-weekly": {
    // Shape of a real rate_limit_event (claude 2.x); the refused window resets in 30 days.
    const now = Math.floor(Date.now() / 1000);
    const reset = now + 30 * 86_400;
    const windows = {
      five_hour: { utilization: 0.4, resetsAt: now + 3_600 },
      seven_day: { utilization: 1, resetsAt: reset },
    };
    out({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: reset, rateLimitType: "seven_day", utilization: 1, unifiedWindows: windows } });
    result(false, "You've hit your limit", 0);
    process.exit(1);
    break;
  }
  default:
    console.error(`unknown scenario ${scenario}`);
    process.exit(2);
}
