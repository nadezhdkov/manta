import { chmodSync, mkdirSync, mkdtempSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter } from "@manta/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Daemon } from "../src/index.ts";
import { tightenPrivate } from "../src/private-files.ts";

const adapter: AgentAdapter = {
  id: "fake",
  capabilities: () => ({ streaming: true, ownTools: true, resumable: false, enforcement: "exact", billing: "metered" }),
  healthcheck: async () => ({ ok: true, detail: "" }),
  run: async () => ({ status: "succeeded", summary: "", artifacts: [], claims: [], usage: [] }),
  cancel: async () => {},
  stopAll: async () => {},
};

const mode = (p: string) => statSync(p).mode & 0o777;
const daemons: Daemon[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const d of daemons.splice(0)) await d.stop();
});

describe("tightenPrivate", () => {
  it("removes group and other bits, never adds any, and leaves a missing path alone", () => {
    const dir = mkdtempSync(join(tmpdir(), "private-"));
    chmodSync(dir, 0o755);
    expect(tightenPrivate(dir)).toBe(0o755);
    expect(mode(dir)).toBe(0o700);
    expect(tightenPrivate(dir)).toBeUndefined(); // already private: nothing to do
    chmodSync(dir, 0o500);
    expect(tightenPrivate(dir)).toBeUndefined();
    expect(mode(dir)).toBe(0o500); // stricter than 0700 stays as it is
    chmodSync(dir, 0o750);
    expect(tightenPrivate(dir)).toBe(0o750);
    expect(mode(dir)).toBe(0o700);
    expect(tightenPrivate(join(dir, "nope"))).toBeUndefined();
  });
});

describe("a Manta home that already existed with a loose mode", () => {
  it("is made private, with its database files, and the owner is told", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const home = mkdtempSync(join(tmpdir(), "mantad-modes-"));
    chmodSync(home, 0o755);
    mkdirSync(join(home, "worktrees"), { mode: 0o755 });
    chmodSync(join(home, "worktrees"), 0o755);
    const daemon = new Daemon({ home, port: 0, adapters: [adapter] });
    daemons.push(daemon);
    await daemon.start();
    expect(mode(home)).toBe(0o700);
    expect(mode(join(home, "worktrees"))).toBe(0o700);
    const files = readdirSync(home).filter((f) => f.startsWith("manta.db"));
    expect(files).toContain("manta.db");
    for (const f of files) expect(mode(join(home, f)) & 0o077, `${f} must not be readable by others`).toBe(0);
    expect(mode(join(home, "token"))).toBe(0o600);
    expect(warn.mock.calls.some((c) => String(c[0]).includes("made") && String(c[0]).includes(home))).toBe(true);
  });

  it("says nothing for a home that was already private", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const home = mkdtempSync(join(tmpdir(), "mantad-modes-"));
    const daemon = new Daemon({ home, port: 0, adapters: [adapter] });
    daemons.push(daemon);
    await daemon.start();
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("private"))).toEqual([]);
  });
});
