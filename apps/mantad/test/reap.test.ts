import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CodeHost } from "../src/code-host.ts";

const alive = (pid: number): boolean => existsSync(`/proc/${pid}`) && !readFileSync(`/proc/${pid}/stat`, "utf8").includes(") Z");

const dir = mkdtempSync(join(tmpdir(), "mantad-reap-"));
const sleeper = join(dir, "sleeper");
writeFileSync(sleeper, "#!/usr/bin/env node\nsetInterval(() => {}, 1000);\n");
chmodSync(sleeper, 0o755);

const pids: number[] = [];
afterEach(() => {
  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
});

/** An editor whose daemon is gone: reparented away from this process, like one left by a daemon that was SIGKILLed. */
async function orphan(dataDir: string): Promise<number> {
  const pidFile = join(mkdtempSync(join(tmpdir(), "mantad-pid-")), "pid");
  spawn("sh", ["-c", `setsid ${sleeper} --host 127.0.0.1 --server-data-dir ${dataDir} & echo $! > ${pidFile}`], { stdio: "ignore" }).unref();
  for (let i = 0; i < 50 && !existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 200));
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  pids.push(pid);
  return pid;
}

/** The `owner` file a daemon writes: its pid and when that process started. */
const stampOf = (pid: number): string => {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  return `${pid} ${stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]}`;
};
const writeOwner = (dataDir: string, owner: string): void => {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "owner"), `${owner}\n`);
};

const host = (home: string, published: unknown[]) => new CodeHost({ serverDir: join(home, "vscode"), home, token: "a".repeat(64), publish: (type, payload) => void published.push({ type, ...payload }) });

describe.skipIf(process.platform !== "linux")("stopping editors an earlier daemon left running", () => {
  it("stops the editor of this home, with its event, and leaves other homes' alone", async () => {
    const home = mkdtempSync(join(tmpdir(), "mantad-home-"));
    const otherHome = mkdtempSync(join(tmpdir(), "mantad-home-"));
    const deadDaemon = spawn("true");
    await new Promise((r) => deadDaemon.once("exit", r));
    writeOwner(join(home, "code", "ws_orphan1"), `${deadDaemon.pid} 12345`); // its daemon is gone
    const mine = await orphan(join(home, "code", "ws_orphan1"));
    const noOwner = await orphan(join(home, "code", "ws_orphan3")); // an editor from before owners were recorded
    const theirs = await orphan(join(otherHome, "code", "ws_orphan2"));
    expect(alive(mine) && alive(theirs)).toBe(true);

    const published: unknown[] = [];
    expect((await host(home, published).reapOrphans()).sort()).toEqual(["ws_orphan1", "ws_orphan3"]);
    expect(alive(mine) || alive(noOwner)).toBe(false);
    expect(alive(theirs)).toBe(true); // another Manta home is not ours to stop
    expect(published).toEqual(expect.arrayContaining([{ type: "code.closed", workspace_id: "ws_orphan1", reason: "exited" }, { type: "code.closed", workspace_id: "ws_orphan3", reason: "exited" }]));
  });

  it("does not touch an editor whose daemon is still running, this one or another on the same home", async () => {
    const home = mkdtempSync(join(tmpdir(), "mantad-home-"));
    const live = await orphan(join(home, "code", "ws_live1"));
    writeOwner(join(home, "code", "ws_live1"), stampOf(process.pid)); // a running daemon owns it
    const reused = await orphan(join(home, "code", "ws_reused1"));
    writeOwner(join(home, "code", "ws_reused1"), `${process.pid} 1`); // that pid now belongs to another process: not the owner
    const published: unknown[] = [];
    expect(await host(home, published).reapOrphans()).toEqual(["ws_reused1"]);
    expect(alive(live)).toBe(true);
    expect(alive(reused)).toBe(false);
  });

  it("ignores a process that only mentions the path, and does nothing when there is nothing", async () => {
    const home = mkdtempSync(join(tmpdir(), "mantad-home-"));
    const bystander = await orphan(join(home, "elsewhere", "ws_x")); // not under <home>/code/
    const lookalike = await orphan(`${home}/code`); // no workspace under it
    const published: unknown[] = [];
    expect(await host(home, published).reapOrphans()).toEqual([]);
    expect(alive(bystander) && alive(lookalike)).toBe(true);
  });
});
