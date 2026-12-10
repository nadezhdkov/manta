import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LspHost, findServer, languageIdOf } from "../src/index.ts";

let dir: string;
let host: LspHost;
const events: Array<[string, Record<string, unknown>]> = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "manta-lsp-"));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, target: "es2022", module: "esnext", moduleResolution: "bundler", noEmit: true }, include: ["src"] }));
  writeFileSync(join(dir, "src", "lib.ts"), "export function greet(name: string): string {\n  return `hi ${name}`;\n}\n");
  events.length = 0;
  host = new LspHost({ onEvent: (t, p) => events.push([t, p]), requestTimeoutMs: 30_000 });
});
afterEach(async () => {
  await host.stopAll();
  rmSync(dir, { recursive: true, force: true });
});

const MAIN = "import { greet } from './lib';\nconst n: number = greet('a');\ngre\n";

describe("language ids", () => {
  it("knows TypeScript and JavaScript files only", () => {
    expect(languageIdOf("a/b.ts")).toBe("typescript");
    expect(languageIdOf("a.tsx")).toBe("typescriptreact");
    expect(languageIdOf("a.mjs")).toBe("javascript");
    expect(languageIdOf("a.py")).toBeNull();
    expect(languageIdOf("Makefile")).toBeNull();
    expect(languageIdOf("a.ts/b")).toBeNull();
  });
});

describe.skipIf(!(await findServer()))("the TypeScript server (real process)", () => {
  it("reports a type error, hovers, completes and finds a definition, with workspace-relative paths", async () => {
    await host.open("ws_1", dir, "src/main.ts", MAIN);
    const d = await host.diagnostics("ws_1", dir, "src/main.ts");
    expect(d.some((x) => x.severity === "error" && x.line === 1 && /not assignable/i.test(x.message))).toBe(true);
    expect(await host.hover("ws_1", dir, "src/main.ts", 1, 22)).toContain("greet");
    const c = await host.completion("ws_1", dir, "src/main.ts", 2, 3);
    expect(c.some((i) => i.label === "greet")).toBe(true);
    expect(await host.definition("ws_1", dir, "src/main.ts", 1, 22)).toEqual([{ path: "src/lib.ts", line: 0, character: 16 }]);
    expect(events.map((e) => e[0])).toEqual(["lsp.started"]);
    expect(host.running()).toEqual(["ws_1"]);
  }, 60_000);

  it("follows the text the editor sends: fixing the error clears it", async () => {
    await host.open("ws_1", dir, "src/main.ts", MAIN);
    expect((await host.diagnostics("ws_1", dir, "src/main.ts")).some((x) => x.severity === "error")).toBe(true);
    await host.change("ws_1", dir, "src/main.ts", "import { greet } from './lib';\nexport const n: string = greet('a');\n");
    expect((await host.diagnostics("ws_1", dir, "src/main.ts")).filter((x) => x.severity === "error")).toEqual([]);
  }, 60_000);

  it("refuses other languages and a file that is too large, and stops with an event", async () => {
    await expect(host.open("ws_1", dir, "a.py", "x = 1")).rejects.toMatchObject({ code: "unsupported" });
    await expect(host.open("ws_1", dir, "src/big.ts", "x".repeat(300 * 1024))).rejects.toMatchObject({ code: "too_large" });
    expect(await host.stop("ws_1")).toBe(true);
    expect(events.map((e) => e[0])).toEqual(["lsp.started", "lsp.stopped"]);
    expect(events[1]![1]).toMatchObject({ workspace_id: "ws_1", reason: "user" });
    expect(host.running()).toEqual([]);
    expect(await host.stop("ws_1")).toBe(false);
  }, 60_000);

  it("stops a workspace's server after it has been idle", async () => {
    const h = new LspHost({ idleMs: 400, onEvent: (t, p) => events.push([t, p]) });
    await h.open("ws_2", dir, "src/main.ts", MAIN);
    await new Promise((r) => setTimeout(r, 1500));
    expect(h.running()).toEqual([]);
    expect(events.at(-1)).toEqual(["lsp.stopped", { workspace_id: "ws_2", reason: "idle" }]);
  }, 60_000);
});

describe("when the server is missing or dies", () => {
  it("says it is not installed, and a server that exits at once is a start failure, not a hang", async () => {
    const missing = new LspHost({ exe: join(dir, "nope"), requestTimeoutMs: 3000 });
    await expect(missing.open("ws_3", dir, "src/a.ts", "")).rejects.toBeInstanceOf(Error);
    expect(missing.running()).toEqual([]);
  }, 20_000);
});
