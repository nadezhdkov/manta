import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CliProcesses, classifyError, cliOutcome, epochToIso, parseAgentEnv, retryAtFromText, scrubbedEnv } from "../src/index.ts";

describe("classifyError", () => {
  it("maps provider messages to retry classes", () => {
    expect(classifyError("429 Too Many Requests")).toBe("rate_limited");
    expect(classifyError("RESOURCE_EXHAUSTED: quota")).toBe("rate_limited");
    expect(classifyError("socket hang up")).toBe("transient");
    expect(classifyError("max budget reached")).toBe("budget_exceeded");
    expect(classifyError("invalid argument")).toBe("fatal");
  });
});

describe("retryAtFromText", () => {
  const now = Date.parse("2026-10-14T12:00:00Z");
  const at = (ms: number) => new Date(now + ms).toISOString();

  it("reads the reset hints providers put in rate-limit messages", () => {
    expect(retryAtFromText("Quota exceeded. Please retry in 23.5s.", now)).toBe(at(23_500));
    expect(retryAtFromText('{"@type":"RetryInfo","retryDelay": "41s"}', now)).toBe(at(41_000));
    expect(retryAtFromText("Weekly limit reached. Refreshes in 167h 2m", now)).toBe(at(167 * 3_600_000 + 2 * 60_000));
    expect(retryAtFromText("rate limited, try again in 5 minutes", now)).toBe(at(300_000));
    expect(retryAtFromText("usage limit reached; resets in 1h30m", now)).toBe(at(5_400_000));
  });

  it("reads the other ways a duration is written", () => {
    expect(retryAtFromText("Try Again After 2 Hours and 5 minutes, please", now)).toBe(at(2 * 3_600_000 + 5 * 60_000));
    expect(retryAtFromText("available again in 1 day, 2 hrs", now)).toBe(at(86_400_000 + 2 * 3_600_000));
    expect(retryAtFromText("retry in 0.5 secs", now)).toBe(at(500));
    // The first hint that has a duration wins; an earlier phrase without one is skipped.
    expect(retryAtFromText("Please retry. It resets in 3m; retry in 9s", now)).toBe(at(180_000));
  });

  it("returns undefined without a hint", () => {
    expect(retryAtFromText("You exceeded your current quota (429)", now)).toBeUndefined();
    expect(retryAtFromText("retry in a while", now)).toBeUndefined();
    expect(retryAtFromText("retry info 5s", now)).toBeUndefined();
    expect(retryAtFromText("retry in 5 msec", now)).toBeUndefined();
    expect(retryAtFromText("retry in 0s", now)).toBeUndefined();
  });

  it("returns undefined, rather than throwing, for a time too far away to be a date", () => {
    expect(retryAtFromText("retry in 9999999999 days", now)).toBeUndefined();
    expect(retryAtFromText('"retryDelay": "99999999999999999s"', now)).toBeUndefined();
  });

  it("reads long runs of spaces, digits and commas in time proportional to their length", () => {
    const long = 200_000;
    const started = performance.now();
    for (const text of [
      "retry in" + " ".repeat(long) + "x",
      "retry in " + "1 ".repeat(long) + "s",
      "retry in 1s" + ", ".repeat(long) + "x",
      "retry in 1s " + "and ".repeat(long) + "x",
      "retry in ".repeat(long / 10) + "x",
    ]) retryAtFromText(text, now);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("converts epoch seconds and milliseconds", () => {
    expect(epochToIso(1792400400)).toBe("2026-10-19T09:00:00.000Z");
    expect(epochToIso(1792400400000)).toBe("2026-10-19T09:00:00.000Z");
  });
});

describe("cliOutcome", () => {
  const exit = { code: 1, signal: null, stderr: "", cancelled: false, timedOut: false };

  it("adds the reset time to a rate-limited failure", () => {
    const result = cliOutcome("gemini", exit, { ok: false, error: "429 RESOURCE_EXHAUSTED. Please retry in 30s.", summary: "", usage: [] }, "");
    expect(result.error?.kind).toBe("rate_limited");
    expect(Date.parse(result.error!.retry_at!)).toBeGreaterThan(Date.now() + 25_000);
  });

  it("leaves other failures alone", () => {
    const result = cliOutcome("gemini", exit, { ok: false, error: "boom, retry in 30s", summary: "", usage: [] }, "");
    expect(result.error).toEqual({ kind: "fatal", message: "boom, retry in 30s" });
  });
});

describe("scrubbedEnv", () => {
  const withEnv = (vars: Record<string, string>, run: () => void) => {
    for (const [k, v] of Object.entries(vars)) process.env[k] = v;
    try {
      run();
    } finally {
      for (const k of Object.keys(vars)) delete process.env[k];
    }
  };

  it("never passes MANTA_SECRET_* or the listed tokens to agents and commands", () => {
    withEnv({ MANTA_SECRET_GITHUB_TOKEN: "github_pat_must_not_leak_123", MANTA_SECRET_ANTHROPIC_API_KEY: "sk-must-not-leak", GH_TOKEN: "gho_must_not_leak" }, () => {
      const env = scrubbedEnv();
      expect(Object.keys(env).filter((k) => /^MANTA_SECRET_/.test(k) || k === "GH_TOKEN")).toEqual([]);
      expect(scrubbedEnv([], { MANTA_SECRET_X: "y" }).MANTA_SECRET_X).toBeUndefined();
      expect(env.PATH).toBe(process.env.PATH);
    });
  });

  it("passes only an allowlist: other secrets in the daemon's environment stay with the daemon", () => {
    withEnv({ AWS_SECRET_ACCESS_KEY: "aws-must-not-leak", NPM_TOKEN: "npm-must-not-leak", DATABASE_URL: "postgres://u:p@h/db", ANTHROPIC_API_KEY: "the agent's own key", LC_ALL: "C.UTF-8", XDG_CONFIG_HOME: "/x" }, () => {
      const env = scrubbedEnv();
      expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
      expect(env.NPM_TOKEN).toBeUndefined();
      expect(env.DATABASE_URL).toBeUndefined();
      expect(env.ANTHROPIC_API_KEY).toBe("the agent's own key");
      expect(env.LC_ALL).toBe("C.UTF-8");
      expect(env.XDG_CONFIG_HOME).toBe("/x");
    });
  });

  it("lets the owner release names and prefixes, but never a listed token or a vault secret", () => {
    withEnv({ AWS_PROFILE: "work", AWS_REGION: "sa-east-1", AWS_SECRET_ACCESS_KEY: "still-hidden", MY_TOOL_URL: "u", GH_TOKEN: "gho_no", MANTA_SECRET_K: "no" }, () => {
      const env = scrubbedEnv(undefined, {}, parseAgentEnv("AWS_PROFILE, AWS_REGION MY_TOOL_* GH_TOKEN MANTA_SECRET_K"));
      expect(env.AWS_PROFILE).toBe("work");
      expect(env.AWS_REGION).toBe("sa-east-1");
      expect(env.MY_TOOL_URL).toBe("u");
      expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
      expect(env.GH_TOKEN).toBeUndefined();
      expect(env.MANTA_SECRET_K).toBeUndefined();
    });
  });

  it("reads MANTA_AGENT_ENV by default, and ignores malformed names", () => {
    withEnv({ MANTA_AGENT_ENV: "KEEP_ME;rm -rf,*,1BAD,GOOD_ONE", KEEP_ME: "a", GOOD_ONE: "b", OTHER: "c" }, () => {
      expect(scrubbedEnv().GOOD_ONE).toBe("b");
      expect(scrubbedEnv().KEEP_ME).toBeUndefined();
      expect(scrubbedEnv().OTHER).toBeUndefined();
    });
    expect(parseAgentEnv("A,B*  C\nD")).toEqual(["A", "B*", "C", "D"]);
  });

  it("adds what the caller sets as it is", () => {
    expect(scrubbedEnv(undefined, { NO_COLOR: "1" }).NO_COLOR).toBe("1");
  });
});

describe("CliProcesses", () => {
  // Some CLIs pick their project from $PWD, not the process cwd: an inherited PWD made agents work in the
  // daemon's directory instead of their worktree.
  it("sets PWD to the working directory, whatever the environment says", async () => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), "manta-cwd-")));
    const lines: string[] = [];
    await new CliProcesses().run({
      taskId: "t",
      command: process.execPath,
      args: ["-e", "console.log(process.env.PWD)"],
      cwd,
      env: { ...process.env, PWD: "/somewhere/else" },
      timeoutMs: 10_000,
      onLine: (l) => lines.push(l),
    });
    expect(lines).toEqual([cwd]);
  });

  const spec = (taskId: string, script: string, extra: Partial<Parameters<CliProcesses["run"]>[0]> = {}) => ({
    taskId,
    command: process.execPath,
    args: ["-e", script],
    cwd: tmpdir(),
    env: { PATH: process.env.PATH ?? "" },
    timeoutMs: 10_000,
    onLine: () => {},
    ...extra,
  });

  it("passes stdin to the process and its lines to the callback, and keeps the tail of stderr", async () => {
    const lines: string[] = [];
    const exit = await new CliProcesses().run(
      spec("t_io", "process.stdin.on('data',d=>console.log('got '+d.toString().trim()));process.stdin.on('end',()=>console.error('x'.repeat(9000)+'END'))", {
        stdin: "hello\n",
        onLine: (l) => lines.push(l),
      }),
    );
    expect(lines).toEqual(["got hello"]);
    expect(exit.code).toBe(0);
    expect(exit.stderr.trimEnd().endsWith("END")).toBe(true);
    expect(exit.stderr.length).toBeLessThanOrEqual(8_000);
  });

  it("cancel stops the process and marks the exit cancelled", async () => {
    const processes = new CliProcesses(200);
    const running = processes.run(spec("t_cancel", "setTimeout(()=>{},60000)"));
    await new Promise((r) => setTimeout(r, 100));
    await processes.cancel("t_cancel");
    const exit = await running;
    expect(exit.cancelled).toBe(true);
    expect(exit.timedOut).toBe(false);
  });

  it("kills a process that outlives its timeout and says so", async () => {
    const exit = await new CliProcesses(200).run(spec("t_timeout", "setTimeout(()=>{},60000)", { timeoutMs: 150 }));
    expect(exit.timedOut).toBe(true);
    expect(exit.cancelled).toBe(false);
  });

  it("escalates to SIGKILL when a process ignores SIGTERM", async () => {
    const processes = new CliProcesses(150);
    const running = processes.run(spec("t_term", "process.on('SIGTERM',()=>{});setTimeout(()=>{},60000)"));
    await new Promise((r) => setTimeout(r, 150));
    await processes.cancel("t_term");
    const exit = await running;
    expect(exit.signal).toBe("SIGKILL");
  });

  it("reports a command that cannot start as a spawn error", async () => {
    const exit = await new CliProcesses().run(spec("t_missing", "", { command: "manta-no-such-cli", args: [] }));
    expect(exit.spawnError).toBeDefined();
  });

  it("stopAll ends every process without marking it cancelled", async () => {
    const processes = new CliProcesses(200);
    const a = processes.run(spec("t_a", "setTimeout(()=>{},60000)"));
    const b = processes.run(spec("t_b", "setTimeout(()=>{},60000)"));
    await new Promise((r) => setTimeout(r, 100));
    await processes.stopAll();
    expect((await a).cancelled).toBe(false);
    expect((await b).cancelled).toBe(false);
  });
});
