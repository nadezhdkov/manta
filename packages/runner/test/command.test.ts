import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { commandArgv, minimalEnv, redactedTail, runCommand } from "../src/index.ts";

const node = (script: string) => [process.execPath, "-e", script];
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (test: () => boolean, ms = 5_000) => {
  const end = Date.now() + ms;
  while (!test() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
  return test();
};

describe("runCommand", () => {
  let dir: string;
  const base = () => ({ cwd: dir, env: { PATH: process.env.PATH ?? "" }, timeoutMs: 10_000 });
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "manta-cmd-")));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("runs a program in the directory and returns its exit code and output", async () => {
    const result = await runCommand(node("process.stdout.write(process.cwd());process.stderr.write(' err');process.exit(3)"), base());
    expect(result).toMatchObject({ code: 3, timedOut: false, aborted: false });
    expect(result.output).toContain(dir);
    expect(result.output).toContain("err");
  });

  it("does not use a shell: operators are plain arguments", async () => {
    const result = await runCommand([process.execPath, "-e", "process.stdout.write(process.argv.slice(1).join('|'))", "&&", "echo", "$HOME", ">out"], base());
    expect(result.output).toBe("&&|echo|$HOME|>out");
    expect(existsSync(join(dir, "out"))).toBe(false);
  });

  it("gives the program exactly the environment it is passed", async () => {
    process.env.MANTA_TEST_LEAK = "secret";
    try {
      const result = await runCommand(node("process.stdout.write(String(process.env.MANTA_TEST_LEAK)+'|'+process.env.X)"), { ...base(), env: { ...base().env, X: "1" } });
      expect(result.output).toBe("undefined|1");
    } finally {
      delete process.env.MANTA_TEST_LEAK;
    }
  });

  it("delivers complete lines, with a last line that has no newline, and strips carriage returns", async () => {
    const lines: string[] = [];
    await runCommand(node("process.stdout.write('one\\r\\ntwo\\nthr');setTimeout(()=>process.stdout.write('ee'),50)"), { ...base(), onLine: (l) => lines.push(l) });
    expect(lines).toEqual(["one", "two", "three"]);
  });

  it("keeps a secret that arrives in two writes whole in one line, so redaction can see it", async () => {
    const token = `ghp_${"a1B2c3D4e5".repeat(3)}`;
    const lines: string[] = [];
    await runCommand(node(`process.stdout.write('token ${token.slice(0, 12)}');setTimeout(()=>process.stdout.write('${token.slice(12)}\\n'),80)`), { ...base(), onLine: (l) => lines.push(l) });
    expect(lines).toEqual([`token ${token}`]);
  });

  it("decodes a multi-byte character split across two writes", async () => {
    const lines: string[] = [];
    await runCommand(node("const b=Buffer.from('é✓\\n');process.stdout.write(b.subarray(0,2));setTimeout(()=>process.stdout.write(b.subarray(2)),50)"), { ...base(), onLine: (l) => lines.push(l) });
    expect(lines).toEqual(["é✓"]);
  });

  it("delivers a very long line in pieces", async () => {
    const lines: string[] = [];
    await runCommand(node("process.stdout.write('x'.repeat(200000))"), { ...base(), onLine: (l) => lines.push(l) });
    expect(lines.length).toBeGreaterThan(1);
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(64 * 1024);
    expect(lines.join("")).toBe("x".repeat(200_000));
  });

  it("keeps only the end of a long output", async () => {
    const result = await runCommand(node("process.stdout.write('a'.repeat(5000)+'END')"), { ...base(), keepChars: 100 });
    expect(result.output).toHaveLength(100);
    expect(result.output.endsWith("END")).toBe(true);
  });

  it("kills the whole process group on timeout, not only the program it started", async () => {
    const pidFile = join(dir, "child.pid");
    const script = `const {spawn}=require('child_process');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});require('fs').writeFileSync(${JSON.stringify(pidFile)},String(c.pid));setInterval(()=>{},1000)`;
    const started = Date.now();
    const result = await runCommand(node(script), { ...base(), timeoutMs: 600, killGraceMs: 300 });
    expect(result).toMatchObject({ code: null, timedOut: true });
    expect(Date.now() - started).toBeLessThan(5_000);
    const child = Number(readFileSync(pidFile, "utf8"));
    expect(await until(() => !alive(child))).toBe(true);
  });

  it("escalates to SIGKILL when the program ignores SIGTERM", async () => {
    const started = Date.now();
    const result = await runCommand(node("process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"), { ...base(), timeoutMs: 300, killGraceMs: 300 });
    expect(result).toMatchObject({ code: null, timedOut: true });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("stops at once when aborted, and not at all when already aborted", async () => {
    const abort = new AbortController();
    const started = Date.now();
    const pending = runCommand(node("setInterval(()=>{},1000)"), { ...base(), signal: abort.signal, killGraceMs: 300 });
    setTimeout(() => abort.abort(), 100);
    expect(await pending).toMatchObject({ code: null, aborted: true, timedOut: false });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(await runCommand(node("process.exit(0)"), { ...base(), signal: abort.signal })).toEqual({ code: null, output: "", timedOut: false, aborted: true });
  });

  it("reports a program that cannot start, and an empty command", async () => {
    const missing = await runCommand(["manta-no-such-program", "--x"], base());
    expect(missing.code).toBeNull();
    expect(missing.spawnError).toMatch(/ENOENT|not found/i);
    expect(await runCommand([], base())).toMatchObject({ code: null, spawnError: "empty command" });
  });

  it("reports a program killed by a signal as having no exit code", async () => {
    const result = await runCommand(node("process.kill(process.pid,'SIGKILL')"), base());
    expect(result).toMatchObject({ code: null, timedOut: false, aborted: false });
  });
});

describe("command helpers", () => {
  it("splits a command on whitespace, like the allowlist reads it", () => {
    expect(commandArgv("  pnpm   test --run ")).toEqual(["pnpm", "test", "--run"]);
    expect(commandArgv("")).toEqual([]);
  });

  it("builds a minimal environment without credentials", () => {
    process.env.GH_TOKEN = "gho_x";
    process.env.MANTA_SECRET_X = "y";
    try {
      const env = minimalEnv({ EXTRA: "1" });
      expect(env).toMatchObject({ CI: "1", EXTRA: "1", PATH: process.env.PATH });
      expect(env.GH_TOKEN).toBeUndefined();
      expect(env.MANTA_SECRET_X).toBeUndefined();
    } finally {
      delete process.env.GH_TOKEN;
      delete process.env.MANTA_SECRET_X;
    }
  });

  it("redacts before it cuts, so a secret at the edge of the tail is still redacted", () => {
    const token = `ghp_${"a1B2c3D4e5".repeat(3)}`;
    const out = redactedTail(`${"x".repeat(100)}${token}`, 40);
    expect(out).not.toContain("a1B2c3D4e5");
    expect(out.endsWith("[REDACTED]")).toBe(true);
    expect(redactedTail("short", 40)).toBe("short");
  });
});
