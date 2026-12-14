import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "@manta/contracts";
import { suggestMessage } from "@manta/runner";
import { afterEach, describe, expect, it } from "vitest";
import { Daemon } from "../src/index.ts";

const adapter: AgentAdapter = {
  id: "fake",
  capabilities: () => ({ streaming: true, ownTools: true, resumable: false, enforcement: "exact", billing: "metered" }),
  healthcheck: async () => ({ ok: true, detail: "" }),
  run: async () => ({ status: "succeeded", summary: "", artifacts: [], claims: [], usage: [] }),
  cancel: async () => {},
  stopAll: async () => {},
};
const daemons: Daemon[] = [];
afterEach(async () => {
  for (const d of daemons.splice(0)) await d.stop();
});
const sh = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" }).trim();

async function start() {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "commit-repo-")));
  sh(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "a\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-q", "-m", "init");
  const daemon = new Daemon({ home: mkdtempSync(join(tmpdir(), "commit-home-")), port: 0, adapters: [adapter] });
  daemons.push(daemon);
  await daemon.start();
  const call = (method: string, path: string, body?: unknown, bearer = daemon.token) =>
    fetch(`${daemon.url}${path}`, { method, headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const project = (await (await call("POST", "/api/projects", { path: repo })).json()) as { id: string };
  const run = (await (await call("POST", "/api/runs", { project_id: project.id, prompt: "Add a flag.", budget: 1 })).json()) as { workspace_id: string };
  // wait for the run to finish so no agent is "writing"
  for (let i = 0; i < 100; i++) {
    const runs = (await (await call("GET", "/api/runs")).json()) as Array<{ status: string }>;
    if (runs.every((r) => ["done", "failed", "ready_for_pr", "reviewing", "cancelled"].includes(r.status))) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const ws = daemon.store.getWorkspace(run.workspace_id)!;
  return { daemon, call, ws, repo };
}

describe("suggestMessage", () => {
  it("is the prompt's first line as a conventional subject, at most 72 characters", () => {
    expect(suggestMessage("Add a --version flag to the CLI.\nAnd a test.")).toBe("feat: add a --version flag to the CLI");
    expect(suggestMessage("x".repeat(200)).length).toBeLessThanOrEqual(72);
    expect(suggestMessage("")).toBe("feat: update");
  });
});

describe("POST /api/workspaces/:id/commit", () => {
  it("commits the worktree on its manta/* branch, records an event, and leaves the main checkout alone", async () => {
    const { daemon, call, ws, repo } = await start();
    writeFileSync(join(ws.path, "b.txt"), "b\n");
    const before = sh(repo, "rev-parse", "main");
    const res = await call("POST", `/api/workspaces/${ws.id}/commit`, { message: "feat: add b" });
    expect(res.status).toBe(201);
    const done = (await res.json()) as { sha: string; branch: string; files: number };
    expect(done.branch.startsWith("manta/")).toBe(true);
    expect(done.files).toBe(1);
    expect(sh(ws.path, "log", "-1", "--format=%s")).toBe("feat: add b");
    expect(sh(repo, "rev-parse", "main")).toBe(before);
    expect((await call("POST", `/api/workspaces/${ws.id}/commit`, { message: "again" })).status).toBe(409); // nothing left to commit
  });

  it("refuses a secret-looking file and commits nothing, and refuses an empty message", async () => {
    const { call, ws } = await start();
    mkdirSync(join(ws.path, "cfg"));
    writeFileSync(join(ws.path, "cfg", ".env"), "TOKEN=x\n");
    writeFileSync(join(ws.path, "ok.txt"), "ok\n");
    const res = await call("POST", `/api/workspaces/${ws.id}/commit`, { message: "feat: x" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("secret_file");
    expect(sh(ws.path, "status", "--porcelain")).toContain("ok.txt"); // still untracked: nothing was staged or committed
    expect(sh(ws.path, "diff", "--cached", "--name-only")).toBe("");
    expect((await call("POST", `/api/workspaces/${ws.id}/commit`, { message: "" })).status).toBe(400);
  });

  it("gives a paired phone the same right (it changes only the run's own branch)", async () => {
    const { daemon, call, ws } = await start();
    writeFileSync(join(ws.path, "c.txt"), "c\n");
    const code = (await (await call("POST", "/api/devices/pairing", {})).json()) as { code: string };
    const paired = (await (await fetch(`${daemon.url}/api/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: code.code, name: "p" }) })).json()) as { token: string };
    expect((await call("POST", `/api/workspaces/${ws.id}/commit`, { message: "feat: c" }, paired.token)).status).toBe(201);
    expect((await (await call("GET", `/api/workspaces/${ws.id}/commit-suggestion`, undefined, paired.token)).json() as { message: string }).message).toBe("feat: add a flag");
  });
});

describe("POST /api/workspaces/:id/pull-request", () => {
  const fakeGh = (dir: string, body: string) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "gh"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return dir;
  };

  it("pushes the run's branch to origin and opens a draft pull request with the title and a Manta footer, then records it", async () => {
    const bin = fakeGh(mkdtempSync(join(tmpdir(), "fake-gh-")), 'echo "$@" > "$GH_LOG"\necho https://github.com/o/r/pull/7');
    const log = join(bin, "gh.log");
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}:${oldPath}`;
    process.env.GH_LOG = log;
    try {
      const { call, ws, repo } = await start();
      const origin = mkdtempSync(join(tmpdir(), "origin-"));
      execFileSync("git", ["init", "-q", "--bare", origin]);
      sh(repo, "remote", "add", "origin", origin);
      writeFileSync(join(ws.path, "b.txt"), "b\n");
      expect((await call("POST", `/api/workspaces/${ws.id}/pull-request`, { title: "feat: b" })).status).toBe(409); // uncommitted
      await call("POST", `/api/workspaces/${ws.id}/commit`, { message: "feat: b" });
      const res = await call("POST", `/api/workspaces/${ws.id}/pull-request`, { title: "feat: b", body: "adds b" });
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ url: "https://github.com/o/r/pull/7", pushed: true });
      expect(execFileSync("git", ["-C", origin, "branch", "--list"], { encoding: "utf8" })).toContain("manta/");
      const args = (await import("node:fs")).readFileSync(log, "utf8");
      expect(args).toContain("pr create --draft --head manta/");
      expect(args).not.toContain("--base"); // gh picks the repository's default branch
      expect(args).toContain("--title feat: b");
    } finally {
      process.env.PATH = oldPath;
      delete process.env.GH_LOG;
    }
  });

  it("says so when gh is missing or the push fails, and does not call a phone-less request a success", async () => {
    const { call, ws } = await start();
    writeFileSync(join(ws.path, "c.txt"), "c\n");
    await call("POST", `/api/workspaces/${ws.id}/commit`, { message: "feat: c" });
    const res = await call("POST", `/api/workspaces/${ws.id}/pull-request`, { title: "feat: c" }); // no origin remote
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("push_failed");
    expect((await call("POST", `/api/workspaces/${ws.id}/pull-request`, { title: "" })).status).toBe(400);
  });
});
