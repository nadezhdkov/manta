import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TerminalError, TerminalHost, type TerminalChunk } from "../src/index.ts";

const hosts: TerminalHost[] = [];
const make = (o: ConstructorParameters<typeof TerminalHost>[0] = {}) => {
  const h = new TerminalHost({ shell: "/bin/sh", ...o });
  hosts.push(h);
  return h;
};
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((h) => h.closeAll()));
});
const dir = () => mkdtempSync(join(tmpdir(), "manta-term-"));
const until = async (cond: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};
const collect = (h: TerminalHost, id: string, after = 0) => {
  const chunks: TerminalChunk[] = [];
  const off = h.attach(id, after, (c) => chunks.push(c));
  return { chunks, text: () => chunks.map((c) => c.data).join(""), off };
};

describe("TerminalHost", () => {
  it("runs a shell in the workspace folder and streams what it prints", async () => {
    const h = make();
    const cwd = dir();
    const t = h.open("ws_1", cwd);
    const out = collect(h, t.id);
    h.write(t.id, "pwd\n");
    await until(() => out.text().includes(cwd));
    expect(h.list("ws_1").map((x) => x.id)).toEqual([t.id]);
    expect(h.list("ws_2")).toEqual([]);
  });

  it("starts the shell with a small environment: nothing of the daemon's leaks in", async () => {
    process.env.MANTA_TEST_SECRET = "s3cret-value";
    try {
      const h = make();
      const t = h.open("ws_1", dir());
      const out = collect(h, t.id);
      h.write(t.id, 'echo "secret=[$MANTA_TEST_SECRET] term=[$TERM]"\n');
      await until(() => out.text().includes("term=[xterm-256color]"));
      expect(out.text()).toContain("secret=[]");
      expect(out.text()).not.toContain("s3cret-value");
    } finally {
      delete process.env.MANTA_TEST_SECRET;
    }
  });

  it("lets a page that reloads attach again and replay what it missed", async () => {
    const h = make();
    const t = h.open("ws_1", dir());
    const first = collect(h, t.id);
    h.write(t.id, "echo first-line\n");
    await until(() => first.text().includes("first-line"));
    const seen = first.chunks.at(-1)!.seq;
    first.off(); // the page goes away
    h.write(t.id, "echo while-away\n");
    await new Promise((r) => setTimeout(r, 300));
    const back = collect(h, t.id, seen); // and comes back knowing up to `seen`
    await until(() => back.text().includes("while-away"));
    expect(back.text()).not.toContain("first-line");
    const all = collect(h, t.id, 0); // a second device sees everything kept
    expect(all.text()).toContain("first-line");
    expect(all.text()).toContain("while-away");
  });

  it("keeps only the last scrollback bytes", async () => {
    const h = make({ scrollbackBytes: 2000 });
    const t = h.open("ws_1", dir());
    const live = collect(h, t.id);
    h.write(t.id, "i=0; while [ $i -lt 400 ]; do echo line-$i-xxxxxxxxxxxxxxxxxxxx; i=$((i+1)); done; echo done-$((1+2))-marker\n");
    await until(() => live.text().includes("done-3-marker"));
    const replay = collect(h, t.id, 0).text();
    expect(Buffer.byteLength(replay)).toBeLessThanOrEqual(2000); // never more than the allowance, even when output arrives in big bursts
    expect(replay).toContain("done-3-marker");
    expect(replay).not.toContain("line-0-");
  });

  it("resizes, and refuses silly sizes", async () => {
    const h = make();
    const t = h.open("ws_1", dir(), 100, 30);
    const out = collect(h, t.id);
    expect(h.resize(t.id, 120, 40)).toMatchObject({ cols: 120, rows: 40 });
    h.write(t.id, "stty size\n");
    await until(() => out.text().includes("40 120"));
    expect(() => h.resize(t.id, 0, 10)).toThrow(TerminalError);
    expect(() => h.open("ws_1", dir(), 9999, 24)).toThrow(/columns/);
  });

  it("ends when the shell exits, says why, and tells followers with an empty chunk", async () => {
    const closed: Array<[string, string]> = [];
    const h = make({ onClosed: (i, r) => closed.push([i.id, r]) });
    const t = h.open("ws_1", dir());
    const out = collect(h, t.id);
    h.write(t.id, "exit\n");
    await until(() => closed.length === 1);
    expect(closed[0]).toEqual([t.id, "exited"]);
    expect(out.chunks.at(-1)!.data).toBe("");
    expect(h.list()).toEqual([]);
    expect(() => h.write(t.id, "x")).toThrow(/no terminal/);
  });

  it("closes on request and on shutdown, with the right reasons", async () => {
    const closed: string[] = [];
    const h = make({ onClosed: (_i, r) => closed.push(r) });
    const a = h.open("ws_1", dir());
    const b = h.open("ws_1", dir());
    // Kill a shell only once it is really running: on a loaded machine a kill sent while the shell is still starting can be late.
    for (const t of [a, b]) {
      const out = collect(h, t.id);
      h.write(t.id, "echo ready-$((40+2))\n");
      await until(() => out.text().includes("ready-42"), 20_000);
    }
    h.close(a.id);
    await until(() => closed.length === 1, 20_000);
    await h.closeAll();
    await until(() => closed.length === 2, 20_000);
    expect(closed).toEqual(["user", "shutdown"]);
  });

  it("limits terminals per workspace, and explains a shell that will not start", () => {
    const h = make({ maxPerWorkspace: 2 });
    h.open("ws_1", dir());
    h.open("ws_1", dir());
    expect(() => h.open("ws_1", dir())).toThrow(/2 terminals/);
    expect(() => h.open("ws_2", dir())).not.toThrow(); // another workspace has its own allowance
    expect(() => make({ shell: "/nonexistent/shell" }).open("ws_9", dir())).toThrow(/could not start/);
  });
});
